// Audio engine: the guitar signal path and everything that taps into it.
//
//   Scarlett → pick input 1/2 → trim → gate → drive → amp → chorus → delay → reverb → limiter → ceiling → speakers
//                                 └→ meters + tuner                                      └→ recorder

import { UNIT_IDS, type ParamOf, type UnitId } from './rig';
import workletUrl from './worklets.ts?worker&url';

export type Channel = '1' | '2' | 'both';

let sharedCtx: AudioContext | null = null;

export function getContext(): AudioContext {
  sharedCtx ??= new AudioContext({ latencyHint: 'interactive' });
  return sharedCtx;
}

// Switches to a context running at the given sample rate, closing the old one.
// Returns true when an existing context was replaced, so anything built on it
// (the engine's graph, the metronome) has to be rebuilt.
async function useSampleRate(sampleRate: number | undefined): Promise<boolean> {
  if (!sampleRate || sharedCtx?.sampleRate === sampleRate) return false;
  const old = sharedCtx;
  sharedCtx = new AudioContext({ latencyHint: 'interactive', sampleRate });
  await old?.close();
  return old !== null;
}

const dbToGain = (db: number) => Math.pow(10, db / 20);
const eqDb = (v: number) => (v - 5) * 2.4; // knob 0–10 → −12…+12 dB, 5 is flat

function glide(param: AudioParam, value: number, ctx: BaseAudioContext, time = 0.02) {
  param.cancelScheduledValues(ctx.currentTime);
  param.setTargetAtTime(value, ctx.currentTime, time);
}

function gainNode(ctx: BaseAudioContext, value = 1): GainNode {
  return new GainNode(ctx, { gain: value });
}

function filter(ctx: BaseAudioContext, type: BiquadFilterType, frequency: number, Q = 0.707, gain = 0): BiquadFilterNode {
  return new BiquadFilterNode(ctx, { type, frequency, Q, gain });
}

function analyser(ctx: BaseAudioContext, fftSize: number): AnalyserNode {
  return new AnalyserNode(ctx, { fftSize });
}

function chain(...nodes: AudioNode[]): AudioNode {
  for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
  return nodes[nodes.length - 1];
}

// tanh soft clipper. k sets how hard it saturates; bias makes it asymmetric like a tube.
// The bias is applied after the gain, not scaled by it: scaling it with k pushed the
// curve's knee off-centre at high gain and silenced everything but big swings.
function clipCurve(k: number, bias = 0): Float32Array<ArrayBuffer> {
  const n = 4096;
  const curve = new Float32Array(n);
  const offset = Math.tanh(bias);
  const norm = 1 + Math.abs(offset);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = (Math.tanh(k * x + bias) - offset) / norm;
  }
  return curve;
}

// Last line of defence after the limiter, which is too slow for the sharpest picks: passes
// everything below about −3 dBFS untouched and rounds off anything louder so the output
// never goes above −1 dBFS. It's fed at half level, so the curve spans ±2 (+6 dBFS).
function ceilingCurve(): Float32Array<ArrayBuffer> {
  const n = 4096;
  const knee = 0.7;
  const room = 0.19;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = ((i / (n - 1)) * 2 - 1) * 2;
    const a = Math.abs(x);
    curve[i] = Math.sign(x) * (a <= knee ? a : knee + room * Math.tanh((a - knee) / room));
  }
  return curve;
}

// Decaying stereo noise: a cheap but convincing room/hall impulse response.
function impulse(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * seconds);
  const buffer = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp((-6.9 * i) / length);
  }
  return buffer;
}

interface Unit<U extends UnitId> {
  readonly input: AudioNode;
  readonly output: AudioNode;
  set(param: ParamOf<U>, value: number): void;
  setEnabled?(on: boolean): void;
}

type UnitMap = { [U in UnitId]: Unit<U> };

abstract class Effect {
  readonly input: GainNode;
  readonly output: GainNode;
  enabled = false;

  constructor(protected readonly ctx: BaseAudioContext) {
    this.input = gainNode(ctx);
    this.output = gainNode(ctx);
  }
}

// Replaces the signal when on; when off the dry signal passes straight through.
abstract class InlineEffect extends Effect {
  protected readonly dry: GainNode;
  protected readonly wet: GainNode;

  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.dry = gainNode(ctx, 1);
    this.wet = gainNode(ctx, 0);
    chain(this.input, this.dry, this.output);
    this.wet.connect(this.output);
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    glide(this.dry.gain, on ? 0 : 1, this.ctx, 0.01);
    glide(this.wet.gain, on ? 1 : 0, this.ctx, 0.01);
  }
}

// Adds to the dry signal; switching off only closes the send, so echoes ring out naturally.
abstract class SendEffect extends Effect {
  protected readonly send: GainNode;

  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.send = gainNode(ctx, 0);
    this.input.connect(this.output);
    this.input.connect(this.send);
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    glide(this.send.gain, on ? 1 : 0, this.ctx, 0.01);
  }
}

class Gate extends InlineEffect implements Unit<'gate'> {
  private readonly node: AudioWorkletNode;

  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.node = new AudioWorkletNode(ctx, 'noise-gate');
    chain(this.input, this.node, this.wet);
  }

  set(param: ParamOf<'gate'>, v: number) {
    if (param === 'threshold') this.node.parameters.get('threshold')!.value = v;
  }
}

// Tube-screamer-ish: mid hump into a soft clipper, then a tone control.
class Drive extends InlineEffect implements Unit<'drive'> {
  private readonly shaper: WaveShaperNode;
  private readonly tone: BiquadFilterNode;
  private readonly level: GainNode;
  private k = 1;
  private levelKnob = 5;

  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.shaper = new WaveShaperNode(ctx, { oversample: '4x' });
    this.tone = filter(ctx, 'lowpass', 3000);
    this.level = gainNode(ctx, 0.5);
    chain(this.input, filter(ctx, 'highpass', 120), filter(ctx, 'peaking', 720, 0.7, 6), this.shaper, this.tone, this.level, this.wet);
  }

  set(param: ParamOf<'drive'>, v: number) {
    switch (param) {
      case 'drive':
        this.k = 1 + Math.pow(v / 10, 2) * 30;
        this.shaper.curve = clipCurve(this.k);
        this.updateLevel();
        break;
      case 'tone':
        // 1.5 kHz (dark) to 12 kHz (open); the middle stays clear rather than muffled.
        glide(this.tone.frequency, 1500 * Math.pow(2, (v / 10) * 3), this.ctx);
        break;
      case 'level':
        this.levelKnob = v;
        this.updateLevel();
        break;
    }
  }

  private updateLevel() {
    glide(this.level.gain, (Math.pow(this.levelKnob / 5, 2) * 1.2) / Math.sqrt(this.k), this.ctx);
  }
}

// Preamp distortion → 3-band tone stack → speaker cabinet.
class Amp implements Unit<'amp'> {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly tight: BiquadFilterNode;
  private readonly shaper: WaveShaperNode;
  private readonly makeup: GainNode;
  private readonly bass: BiquadFilterNode;
  private readonly mid: BiquadFilterNode;
  private readonly treble: BiquadFilterNode;

  constructor(private readonly ctx: BaseAudioContext) {
    this.input = gainNode(ctx);
    // Cutting lows before clipping keeps high gain tight instead of a muddy, buzzing wash.
    this.tight = filter(ctx, 'highpass', 90);
    this.shaper = new WaveShaperNode(ctx, { oversample: '4x' });
    this.makeup = gainNode(ctx);
    this.bass = filter(ctx, 'lowshelf', 120);
    this.mid = filter(ctx, 'peaking', 700, 0.8);
    this.treble = filter(ctx, 'highshelf', 3200);
    this.output = gainNode(ctx, 0.5);
    // A rough 1x12 cabinet: no sub-bass rumble, no fizzy top end.
    const cabinet = [
      filter(ctx, 'highpass', 75),
      filter(ctx, 'peaking', 110, 1, 1.5),
      filter(ctx, 'peaking', 2000, 1, 2),
      filter(ctx, 'lowpass', 5000, 0.9),
      filter(ctx, 'lowpass', 7000, 0.6),
    ];
    // The lowpass before clipping keeps pick and string noise from turning into fizz.
    chain(this.input, this.tight, filter(ctx, 'lowpass', 6500, 0.5), this.shaper, this.makeup, this.bass, this.mid, this.treble, ...cabinet, this.output);
  }

  set(param: ParamOf<'amp'>, v: number) {
    switch (param) {
      case 'gain': {
        const k = 1 + Math.pow(v / 10, 2.2) * 50;
        this.shaper.curve = clipCurve(k, 0.25);
        glide(this.tight.frequency, 90 + (v / 10) * 110, this.ctx);
        // Tame the level jump from clipping, but keep dirty sounds about as loud as clean ones.
        glide(this.makeup.gain, Math.pow(k, -0.35), this.ctx);
        break;
      }
      case 'bass': glide(this.bass.gain, eqDb(v), this.ctx); break;
      case 'mid': glide(this.mid.gain, eqDb(v), this.ctx); break;
      case 'treble': glide(this.treble.gain, eqDb(v), this.ctx); break;
      case 'volume': glide(this.output.gain, Math.pow(v / 10, 2) * 2, this.ctx); break;
    }
  }
}

// Two modulated delay voices panned left and right for a wide shimmer.
class Chorus extends InlineEffect implements Unit<'chorus'> {
  private readonly dryMix: GainNode;
  private readonly wetMix: GainNode;
  private readonly lfo: OscillatorNode;
  private readonly depthL: GainNode;
  private readonly depthR: GainNode;

  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.dryMix = gainNode(ctx, 1);
    this.wetMix = gainNode(ctx, 0.5);
    this.lfo = new OscillatorNode(ctx, { frequency: 1 });
    this.depthL = gainNode(ctx, 0.002);
    this.depthR = gainNode(ctx, -0.002);
    chain(this.input, this.dryMix, this.wet);
    for (const [depth, pan] of [[this.depthL, -0.7], [this.depthR, 0.7]] as const) {
      const delay = new DelayNode(ctx, { maxDelayTime: 0.05, delayTime: 0.012 });
      this.lfo.connect(depth).connect(delay.delayTime);
      chain(this.input, delay, new StereoPannerNode(ctx, { pan }), this.wetMix);
    }
    this.wetMix.connect(this.wet);
    this.lfo.start();
  }

  set(param: ParamOf<'chorus'>, v: number) {
    switch (param) {
      case 'rate':
        glide(this.lfo.frequency, v, this.ctx);
        break;
      case 'depth': {
        const d = (v / 10) * 0.005;
        glide(this.depthL.gain, d, this.ctx);
        glide(this.depthR.gain, -d, this.ctx);
        break;
      }
      case 'mix':
        glide(this.wetMix.gain, (v / 10) * 0.8, this.ctx);
        glide(this.dryMix.gain, 1 - (v / 10) * 0.4, this.ctx);
        break;
    }
  }
}

// Echo with a darkening feedback loop, like an analog delay.
class Delay extends SendEffect implements Unit<'delay'> {
  private readonly delay: DelayNode;
  private readonly feedback: GainNode;
  private readonly mix: GainNode;

  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.delay = new DelayNode(ctx, { maxDelayTime: 2 });
    const damp = filter(ctx, 'lowpass', 3500);
    this.feedback = gainNode(ctx, 0.35);
    this.mix = gainNode(ctx, 0.3);
    chain(this.send, this.delay, damp, this.feedback, this.delay);
    chain(damp, this.mix, this.output);
  }

  set(param: ParamOf<'delay'>, v: number) {
    switch (param) {
      case 'time': glide(this.delay.delayTime, v / 1000, this.ctx, 0.05); break;
      case 'feedback': glide(this.feedback.gain, (v / 10) * 0.85, this.ctx); break;
      case 'mix': glide(this.mix.gain, v / 10, this.ctx); break;
    }
  }
}

class Reverb extends SendEffect implements Unit<'reverb'> {
  private readonly convolver: ConvolverNode;
  private readonly mix: GainNode;
  private pending?: ReturnType<typeof setTimeout>;

  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.convolver = new ConvolverNode(ctx);
    this.mix = gainNode(ctx, 0.25);
    chain(this.send, filter(ctx, 'highpass', 200), this.convolver, filter(ctx, 'lowpass', 6000), this.mix, this.output);
  }

  set(param: ParamOf<'reverb'>, v: number) {
    switch (param) {
      case 'size':
        // Building a new impulse is the slow part, so wait until the knob settles.
        clearTimeout(this.pending);
        this.pending = setTimeout(() => {
          this.convolver.buffer = impulse(this.ctx, 0.6 + (v / 10) * 5.4);
        }, 120);
        break;
      case 'mix':
        glide(this.mix.gain, (v / 10) * 1.2, this.ctx);
        break;
    }
  }
}

interface Graph {
  ctx: AudioContext;
  splitter: ChannelSplitterNode;
  channelGains: [GainNode, GainNode];
  channelMeters: [AnalyserNode, AnalyserNode];
  trim: GainNode;
  inputMeter: AnalyserNode;
  units: UnitMap;
  limiter: DynamicsCompressorNode;
  ceiling: WaveShaperNode;
  monitor: GainNode;
  recorderNode: AudioWorkletNode;
}

export interface InputInfo {
  label: string;
  deviceId: string;
  channels: number;
  // The audio context was rebuilt at a new sample rate; output device, mute and
  // metronome need setting up again.
  contextChanged: boolean;
}

async function buildGraph(): Promise<Graph> {
  const ctx = getContext();
  await ctx.audioWorklet.addModule(workletUrl);

  const splitter = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
  const channelGains: [GainNode, GainNode] = [gainNode(ctx, 1), gainNode(ctx, 0)];
  const channelMeters: [AnalyserNode, AnalyserNode] = [analyser(ctx, 1024), analyser(ctx, 1024)];
  const trim = gainNode(ctx);
  const inputMeter = analyser(ctx, 4096);
  channelGains.forEach((g, i) => {
    splitter.connect(g, i);
    splitter.connect(channelMeters[i], i);
    g.connect(trim);
  });
  trim.connect(inputMeter);

  const units: UnitMap = {
    gate: new Gate(ctx),
    drive: new Drive(ctx),
    amp: new Amp(ctx),
    chorus: new Chorus(ctx),
    delay: new Delay(ctx),
    reverb: new Reverb(ctx),
  };

  // Safety net so a feedback squeal or a huge preset can't blast your ears.
  const limiter = new DynamicsCompressorNode(ctx, { threshold: -3, knee: 0, ratio: 20, attack: 0.002, release: 0.1 });
  const monitor = gainNode(ctx, 1);
  // Every stage keeps headroom so nothing clips along the way; this brings the finished
  // sound up to the loudness of other audio on the computer. The limiter catches peaks.
  const outputBoost = gainNode(ctx, dbToGain(6));

  let node: AudioNode = trim;
  for (const id of UNIT_IDS) {
    node.connect(units[id].input);
    node = units[id].output;
  }
  const ceiling = new WaveShaperNode(ctx, { curve: ceilingCurve(), oversample: '4x' });
  chain(node, outputBoost, limiter, gainNode(ctx, 0.5), ceiling, monitor, ctx.destination);

  const recorderNode = new AudioWorkletNode(ctx, 'tap-recorder', { channelCount: 2, channelCountMode: 'explicit' });
  ceiling.connect(recorderNode);
  recorderNode.connect(ctx.destination); // silent; keeps the node running

  return { ctx, splitter, channelGains, channelMeters, trim, inputMeter, units, limiter, ceiling, monitor, recorderNode };
}

export class Engine {
  private graph: Graph | null = null;
  private building: Promise<Graph> | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  // Called when the input stops on its own: a USB glitch, a sample-rate change,
  // or another app taking the interface. Not called for close().
  onInputLost: (() => void) | null = null;

  async init(): Promise<Graph> {
    this.building ??= buildGraph();
    this.graph = await this.building;
    return this.graph;
  }

  private get g(): Graph {
    if (!this.graph) throw new Error('Audio engine has not started yet');
    return this.graph;
  }

  get ctx(): AudioContext {
    return this.g.ctx;
  }

  get inputMeter(): AnalyserNode {
    return this.g.inputMeter;
  }

  get recorderNode(): AudioWorkletNode {
    return this.g.recorderNode;
  }

  async open(deviceId: string): Promise<InputInfo> {
    this.close();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        // Voice-call processing ruins a guitar signal and adds latency.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
      },
    });
    const track = stream.getAudioTracks()[0];
    const settings = track.getSettings();
    // Run at the interface's own sample rate: converting between rates adds
    // buffering, and so delay, on the way in.
    const contextChanged = await useSampleRate(settings.sampleRate);
    if (contextChanged) {
      this.graph = null;
      this.building = null;
    }
    const { ctx, splitter } = await this.init();
    await ctx.resume();
    this.stream = stream;
    this.source = ctx.createMediaStreamSource(stream);
    this.source.connect(splitter);
    track.addEventListener('ended', () => {
      if (this.stream === stream) this.onInputLost?.();
    });
    return { label: track.label, deviceId: settings.deviceId ?? '', channels: settings.channelCount ?? 1, contextChanged };
  }

  close() {
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.source = null;
    this.stream = null;
  }

  set<U extends UnitId>(unitId: U, param: ParamOf<U>, value: number) {
    this.graph?.units[unitId].set(param, value);
  }

  setEnabled(unitId: UnitId, on: boolean) {
    this.graph?.units[unitId].setEnabled?.(on);
  }

  setTrim(db: number) {
    if (this.graph) glide(this.graph.trim.gain, dbToGain(db), this.graph.ctx);
  }

  setChannel(which: Channel) {
    if (!this.graph) return;
    const levels = which === '2' ? [0, 1] : which === 'both' ? [1, 1] : [1, 0];
    const { ctx, channelGains } = this.graph;
    channelGains.forEach((g, i) => glide(g.gain, levels[i], ctx));
  }

  setMuted(muted: boolean) {
    if (this.graph) glide(this.graph.monitor.gain, muted ? 0 : 1, this.graph.ctx, 0.01);
  }

  get canChooseOutput(): boolean {
    return typeof AudioContext.prototype.setSinkId === 'function';
  }

  async setOutput(deviceId: string) {
    const { ctx } = await this.init();
    await ctx.setSinkId?.(deviceId === 'default' ? '' : deviceId);
  }

  latencyMs(): number | null {
    const ctx = this.graph?.ctx;
    return ctx ? Math.round((ctx.baseLatency + ctx.outputLatency) * 1000) : null;
  }

  // Loudest peak over a short window, in dB. With the strings muted, that's the guitar's hum and hiss.
  async measurePeakDb(ms: number): Promise<number> {
    const meter = this.g.inputMeter;
    const buf = new Float32Array(meter.fftSize);
    let peak = 0;
    const end = performance.now() + ms;
    while (performance.now() < end) {
      meter.getFloatTimeDomainData(buf);
      for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
      await new Promise((r) => setTimeout(r, 50));
    }
    return 20 * Math.log10(peak + 1e-9);
  }

  channelPeaks(buf: Float32Array<ArrayBuffer>): [number, number] {
    const peakOf = (a: AnalyserNode) => {
      a.getFloatTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = Math.abs(buf[i]);
        if (v > peak) peak = v;
      }
      return peak;
    };
    const [a, b] = this.g.channelMeters;
    return [peakOf(a), peakOf(b)];
  }
}
