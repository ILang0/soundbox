import { role } from './dom';
import { getContext } from './engine';

interface MetronomeEvents {
  beat: number;
  state: boolean;
}
type Listener<T> = (value: T) => void;

// Sample-accurate click: a short timer looks ahead and schedules clicks on the
// audio clock, so the beat stays steady even if the page is busy.
export class Metronome {
  bpm = 90;
  beats = 4;
  running = false;
  private volume = 0.7;
  private generation = 0;
  private beat = 0;
  private nextTime = 0;
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly listeners: { [K in keyof MetronomeEvents]: Set<Listener<MetronomeEvents[K]>> } = {
    beat: new Set(),
    state: new Set(),
  };

  on<K extends keyof MetronomeEvents>(type: K, fn: Listener<MetronomeEvents[K]>): () => void {
    this.listeners[type].add(fn);
    return () => this.listeners[type].delete(fn);
  }

  private emit<K extends keyof MetronomeEvents>(type: K, value: MetronomeEvents[K]) {
    for (const fn of this.listeners[type]) fn(value);
  }

  start() {
    if (this.running) return;
    const ctx = (this.ctx = getContext());
    void ctx.resume();
    if (this.out?.context !== ctx) {
      this.out = ctx.createGain();
      this.out.connect(ctx.destination);
    }
    this.out.gain.value = this.volume;
    this.beat = 0;
    this.nextTime = ctx.currentTime + 0.1;
    this.running = true;
    this.generation++;
    this.timer = setInterval(() => this.schedule(), 25);
    this.schedule();
    this.emit('state', true);
  }

  stop() {
    if (!this.running) return;
    clearInterval(this.timer);
    this.running = false;
    this.emit('state', false);
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.out) this.out.gain.value = v;
  }

  private schedule() {
    const ctx = this.ctx!;
    const generation = this.generation;
    while (this.nextTime < ctx.currentTime + 0.12) {
      const beat = this.beat % this.beats;
      this.click(this.nextTime, beat === 0);
      const wait = (this.nextTime - ctx.currentTime) * 1000;
      setTimeout(() => this.running && this.generation === generation && this.emit('beat', beat), Math.max(0, wait));
      this.nextTime += 60 / this.bpm;
      this.beat++;
    }
  }

  private click(time: number, accent: boolean) {
    const ctx = this.ctx!;
    const osc = new OscillatorNode(ctx, { frequency: accent ? 1600 : 1000 });
    const env = new GainNode(ctx, { gain: 0 });
    env.gain.setValueAtTime(0, time);
    env.gain.linearRampToValueAtTime(accent ? 1 : 0.6, time + 0.002);
    env.gain.exponentialRampToValueAtTime(0.001, time + 0.06);
    osc.connect(env).connect(this.out!);
    osc.start(time);
    osc.stop(time + 0.07);
  }
}

const tempoWord = (bpm: number) => (bpm < 70 ? 'Slow' : bpm < 100 ? 'Relaxed' : bpm < 130 ? 'Medium' : bpm < 160 ? 'Fast' : 'Very fast');

export class MetronomePanel {
  private readonly bpmEl: HTMLElement;
  private readonly word: HTMLElement;
  private readonly slider: HTMLInputElement;
  private readonly dotsEl: HTMLElement;
  private readonly toggleBtn: HTMLButtonElement;
  private dots: HTMLElement[] = [];
  private taps: number[] = [];

  constructor(
    private readonly metronome: Metronome,
    root: HTMLElement,
  ) {
    this.bpmEl = role(root, 'bpm');
    this.word = role(root, 'word');
    this.slider = role<HTMLInputElement>(root, 'slider');
    this.dotsEl = role(root, 'dots');
    this.toggleBtn = role<HTMLButtonElement>(root, 'toggle');

    role(root, 'minus').addEventListener('click', () => this.setBpm(metronome.bpm - 1));
    role(root, 'plus').addEventListener('click', () => this.setBpm(metronome.bpm + 1));
    this.slider.addEventListener('input', () => this.setBpm(Number(this.slider.value)));
    role(root, 'tap').addEventListener('click', () => this.tap());
    const beats = role<HTMLSelectElement>(root, 'beats');
    beats.addEventListener('change', () => {
      metronome.beats = Number(beats.value);
      this.renderDots();
    });
    const volume = role<HTMLInputElement>(root, 'volume');
    volume.addEventListener('input', () => metronome.setVolume(Number(volume.value)));
    this.toggleBtn.addEventListener('click', () => (metronome.running ? metronome.stop() : metronome.start()));

    metronome.on('state', (running) => {
      this.toggleBtn.textContent = running ? 'Stop' : 'Start';
      if (!running) this.dots.forEach((d) => d.classList.remove('lit'));
    });
    metronome.on('beat', (beat) => {
      const dot = this.dots[beat];
      if (!dot) return;
      dot.classList.add('lit');
      setTimeout(() => dot.classList.remove('lit'), 110);
    });

    this.renderDots();
    this.setBpm(metronome.bpm);
  }

  private setBpm(value: number) {
    const bpm = Math.min(220, Math.max(40, Math.round(value)));
    this.metronome.bpm = bpm;
    this.bpmEl.textContent = String(bpm);
    this.slider.value = String(bpm);
    this.word.textContent = tempoWord(bpm);
  }

  private tap() {
    const now = performance.now();
    if (now - (this.taps.at(-1) ?? 0) > 2000) this.taps = [];
    this.taps.push(now);
    if (this.taps.length > 5) this.taps.shift();
    if (this.taps.length >= 2) {
      const interval = (this.taps[this.taps.length - 1] - this.taps[0]) / (this.taps.length - 1);
      this.setBpm(60000 / interval);
    }
  }

  private renderDots() {
    this.dots = Array.from({ length: this.metronome.beats }, (_, i) => {
      const dot = document.createElement('span');
      dot.className = `dot${i === 0 ? ' first' : ''}`;
      return dot;
    });
    this.dotsEl.replaceChildren(...this.dots);
  }
}
