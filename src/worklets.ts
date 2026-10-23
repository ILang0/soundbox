// Audio-thread processors. Loaded once by engine.ts via audioWorklet.addModule().

import type { RecorderCommand, RecorderMessage } from './recorder-protocol';

// Shape of a processor's static parameterDescriptors (not in @types/audioworklet).
interface ParamDescriptor {
  name: string;
  defaultValue?: number;
  minValue?: number;
  maxValue?: number;
  automationRate?: 'a-rate' | 'k-rate';
}

// Noise gate: opens when the guitar is louder than the threshold, then fades
// out smoothly once it drops below, so hum and hiss vanish between notes.
class NoiseGate extends AudioWorkletProcessor {
  static get parameterDescriptors(): ParamDescriptor[] {
    return [{ name: 'threshold', defaultValue: -55, minValue: -100, maxValue: 0, automationRate: 'k-rate' }];
  }

  private env = 0;
  private gain = 0;
  private hold = 0;
  private readonly attack = 1 - Math.exp(-1 / (0.001 * sampleRate));
  private readonly release = 1 - Math.exp(-1 / (0.08 * sampleRate));
  private readonly envDecay = Math.exp(-1 / (0.02 * sampleRate));
  private readonly holdSamples = Math.round(0.05 * sampleRate);

  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true;

    const open = Math.pow(10, parameters.threshold[0] / 20);
    const close = open * 0.5;
    for (let i = 0; i < input[0].length; i++) {
      let peak = 0;
      for (let c = 0; c < input.length; c++) {
        const v = Math.abs(input[c][i]);
        if (v > peak) peak = v;
      }
      this.env = peak > this.env ? peak : this.env * this.envDecay;
      if (this.env > open) this.hold = this.holdSamples;
      else if (this.env < close && this.hold > 0) this.hold--;

      const target = this.hold > 0 ? 1 : 0;
      this.gain += (target - this.gain) * (target > this.gain ? this.attack : this.release);
      for (let c = 0; c < output.length; c++) output[c][i] = (input[c] ?? input[0])[i] * this.gain;
    }
    return true;
  }
}

// Recorder tap: copies whatever reaches it to the main thread in blocks while
// recording. Its own output stays silent.
const BLOCK = 4096;

class TapRecorder extends AudioWorkletProcessor {
  private recording = false;
  private readonly buffers = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  private fill = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<RecorderCommand>) => {
      if (e.data === 'start') {
        this.fill = 0;
        this.recording = true;
      } else {
        this.recording = false;
        this.flush();
        this.send('done');
      }
    };
  }

  private send(message: RecorderMessage) {
    this.port.postMessage(message);
  }

  private flush() {
    if (!this.fill) return;
    this.send(this.buffers.map((b) => b.slice(0, this.fill)));
    this.fill = 0;
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.recording) return true;
    const input = inputs[0];
    const frames = input.length ? input[0].length : 128;
    for (let ch = 0; ch < 2; ch++) {
      const src = input[ch] ?? input[0];
      if (src) this.buffers[ch].set(src, this.fill);
      else this.buffers[ch].fill(0, this.fill, this.fill + frames);
    }
    this.fill += frames;
    if (this.fill >= BLOCK) this.flush();
    return true;
  }
}

registerProcessor('noise-gate', NoiseGate);
registerProcessor('tap-recorder', TapRecorder);
