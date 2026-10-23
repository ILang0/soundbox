import { role } from './dom';
import type { Engine } from './engine';

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const STRINGS = [
  { name: 'E', midi: 40, label: '6th (low E)' },
  { name: 'A', midi: 45, label: '5th (A)' },
  { name: 'D', midi: 50, label: '4th (D)' },
  { name: 'G', midi: 55, label: '3rd (G)' },
  { name: 'B', midi: 59, label: '2nd (B)' },
  { name: 'e', midi: 64, label: '1st (high e)' },
];
const IN_TUNE_CENTS = 5;

// YIN pitch detection, limited to the guitar's range (≈60 Hz – 1 kHz).
export function detectPitch(buf: Float32Array, sampleRate: number): number | null {
  let rms = 0;
  for (let i = 0; i < buf.length; i++) rms += buf[i] * buf[i];
  if (Math.sqrt(rms / buf.length) < 0.004) return null;

  const minLag = Math.floor(sampleRate / 1000);
  const maxLag = Math.floor(sampleRate / 60);
  const window = buf.length - maxLag;
  const d = new Float32Array(maxLag + 2);
  for (let tau = 1; tau <= maxLag + 1; tau++) {
    let sum = 0;
    for (let i = 0; i < window; i++) {
      const diff = buf[i] - buf[i + tau];
      sum += diff * diff;
    }
    d[tau] = sum;
  }
  // Cumulative mean normalized difference.
  let running = 0;
  d[0] = 1;
  for (let tau = 1; tau <= maxLag + 1; tau++) {
    running += d[tau];
    d[tau] = running ? (d[tau] * tau) / running : 1;
  }

  let tau = -1;
  for (let t = minLag; t <= maxLag; t++) {
    if (d[t] < 0.15) {
      while (t < maxLag && d[t + 1] < d[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) return null;

  // Parabolic interpolation for sub-sample accuracy.
  const a = d[tau - 1];
  const b = d[tau];
  const c = d[tau + 1];
  const denom = a - 2 * b + c;
  const shift = denom ? (a - c) / (2 * denom) : 0;
  return sampleRate / (tau + shift);
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

export class TunerPanel {
  private readonly toggleBtn: HTMLButtonElement;
  private readonly muteBox: HTMLInputElement;
  private readonly noteEl: HTMLElement;
  private readonly needle: HTMLElement;
  private readonly message: HTMLElement;
  private readonly stringEls: HTMLElement[];
  private history: number[] = [];
  private lastHeard = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private buf = new Float32Array(0);

  constructor(
    private readonly engine: Engine,
    root: HTMLElement,
    private readonly onMute: (muted: boolean) => void,
  ) {
    this.toggleBtn = role<HTMLButtonElement>(root, 'toggle');
    this.muteBox = role<HTMLInputElement>(root, 'mute');
    this.noteEl = role(root, 'note');
    this.needle = role(root, 'needle');
    this.message = role(root, 'message');
    const strings = role(root, 'strings');
    this.stringEls = STRINGS.map((s) => {
      const el = document.createElement('span');
      el.className = 'string';
      el.textContent = s.name;
      el.title = `${s.label} string`;
      strings.append(el);
      return el;
    });

    this.toggleBtn.addEventListener('click', () => (this.timer ? this.stop() : this.start()));
    this.muteBox.addEventListener('change', () => this.timer && this.onMute(this.muteBox.checked));
  }

  setLive(live: boolean) {
    this.toggleBtn.disabled = !live;
    if (!live) this.stop();
  }

  start() {
    this.buf = new Float32Array(this.engine.inputMeter.fftSize);
    this.timer = setInterval(() => this.update(), 50);
    this.toggleBtn.textContent = 'Stop tuner';
    this.onMute(this.muteBox.checked);
    this.showIdle('Play one open string and let it ring.');
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    this.toggleBtn.textContent = 'Start tuner';
    this.onMute(false);
    this.showIdle('Start the tuner, then play one open string at a time.');
  }

  private update() {
    this.engine.inputMeter.getFloatTimeDomainData(this.buf);
    const freq = detectPitch(this.buf, this.engine.ctx.sampleRate);
    const now = performance.now();
    if (freq) {
      this.history.push(freq);
      if (this.history.length > 5) this.history.shift();
      this.lastHeard = now;
      this.show(median(this.history));
    } else if (now - this.lastHeard > 600 && this.history.length) {
      this.history = [];
      this.showIdle('Play one open string and let it ring.');
    }
  }

  private show(freq: number) {
    const midiFloat = 69 + 12 * Math.log2(freq / 440);
    const midi = Math.round(midiFloat);
    this.noteEl.innerHTML = `${NOTE_NAMES[((midi % 12) + 12) % 12]}<sub>${Math.floor(midi / 12) - 1}</sub>`;

    // Coach toward the nearest open string rather than the nearest note.
    let nearest = 0;
    STRINGS.forEach((s, i) => {
      if (Math.abs(midiFloat - s.midi) < Math.abs(midiFloat - STRINGS[nearest].midi)) nearest = i;
    });
    const target = STRINGS[nearest];
    const cents = Math.round((midiFloat - target.midi) * 100);
    const inTune = Math.abs(cents) <= IN_TUNE_CENTS;

    this.needle.classList.add('show');
    this.needle.style.left = `${50 + Math.max(-50, Math.min(50, cents))}%`;
    this.noteEl.classList.toggle('in-tune', inTune);
    this.stringEls.forEach((el, i) => {
      el.classList.toggle('near', i === nearest && !inTune);
      el.classList.toggle('ok', i === nearest && inTune);
    });

    this.message.classList.toggle('good', inTune);
    if (inTune) this.message.textContent = `${target.label} string is in tune ✓`;
    else if (cents < 0) this.message.textContent = `${target.label}: too low. Tighten it a little ↑`;
    else this.message.textContent = `${target.label}: too high. Loosen it a little ↓`;
  }

  private showIdle(text: string) {
    this.noteEl.textContent = '–';
    this.noteEl.classList.remove('in-tune');
    this.needle.classList.remove('show');
    this.message.classList.remove('good');
    this.message.textContent = text;
    this.stringEls.forEach((el) => el.classList.remove('near', 'ok'));
  }
}
