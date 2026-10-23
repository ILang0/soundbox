import { role } from './dom';
import type { Engine } from './engine';
import type { Metronome } from './metronome';
import type { RecorderCommand, RecorderMessage } from './recorder-protocol';

// 16-bit stereo WAV: plays everywhere and drops straight into GarageBand or Logic.
export function encodeWav(chunks: Float32Array[][], sampleRate: number): Blob {
  const frames = chunks.reduce((n, c) => n + c[0].length, 0);
  const buffer = new ArrayBuffer(44 + frames * 4);
  const view = new DataView(buffer);
  const text = (offset: number, s: string) => [...s].forEach((ch, i) => view.setUint8(offset + i, ch.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + frames * 4, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 2, true); // stereo
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, frames * 4, true);

  let offset = 44;
  const toInt = (v: number) => (Math.max(-1, Math.min(1, v)) * 0x7fff) | 0;
  for (const [left, right] of chunks) {
    for (let i = 0; i < left.length; i++) {
      view.setInt16(offset, toInt(left[i]), true);
      view.setInt16(offset + 2, toInt(right[i]), true);
      offset += 4;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

const formatTime = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

type Status = 'idle' | 'counting' | 'recording';
const BUTTON_LABELS: Record<Status, string> = { idle: 'Record', counting: 'Cancel count-in', recording: 'Stop recording' };

export class RecorderPanel {
  private readonly button: HTMLButtonElement;
  private readonly clock: HTMLElement;
  private readonly countIn: HTMLInputElement;
  private readonly list: HTMLElement;
  private readonly empty: HTMLElement;
  private status: Status = 'idle';
  private takeCount = 0;
  private chunks: Float32Array[][] = [];
  private startedAt = 0;
  private clockTimer: ReturnType<typeof setInterval> | undefined;
  private offBeat: (() => void) | null = null;
  private ownsMetronome = false;

  constructor(
    private readonly engine: Engine,
    private readonly metronome: Metronome,
    root: HTMLElement,
  ) {
    this.button = role<HTMLButtonElement>(root, 'record');
    this.clock = role(root, 'clock');
    this.countIn = role<HTMLInputElement>(root, 'count-in');
    this.list = role(root, 'takes');
    this.empty = role(root, 'empty');
    this.button.addEventListener('click', () => this.toggle());
  }

  setLive(live: boolean) {
    this.button.disabled = !live;
    if (!live) this.cancel();
  }

  private toggle() {
    if (this.status === 'idle') this.arm();
    else this.cancel();
  }

  private command(cmd: RecorderCommand) {
    this.engine.recorderNode.port.postMessage(cmd);
  }

  // Count one bar on the metronome, then start on the next downbeat.
  private arm() {
    if (!this.countIn.checked) return this.begin();
    this.status = 'counting';
    this.ownsMetronome = !this.metronome.running;
    this.metronome.stop();
    let count = 0;
    this.offBeat = this.metronome.on('beat', () => {
      count++;
      if (count <= this.metronome.beats) {
        this.clock.textContent = `${count}…`;
      } else {
        this.offBeat?.();
        this.offBeat = null;
        this.begin();
      }
    });
    this.metronome.start();
    this.clock.textContent = 'Ready…';
    this.render();
  }

  private begin() {
    this.chunks = [];
    this.engine.recorderNode.port.onmessage = (e: MessageEvent<RecorderMessage>) => {
      if (e.data === 'done') this.saveTake();
      else this.chunks.push(e.data);
    };
    this.command('start');
    this.status = 'recording';
    this.startedAt = performance.now();
    this.clock.textContent = '0:00';
    this.clockTimer = setInterval(() => {
      this.clock.textContent = formatTime((performance.now() - this.startedAt) / 1000);
    }, 250);
    this.render();
  }

  private cancel() {
    if (this.status === 'idle') return;
    if (this.status === 'counting') {
      this.offBeat?.();
      this.offBeat = null;
      this.clock.textContent = '0:00';
    } else {
      this.command('stop');
      clearInterval(this.clockTimer);
    }
    if (this.ownsMetronome) this.metronome.stop();
    this.ownsMetronome = false;
    this.status = 'idle';
    this.render();
  }

  private render() {
    this.button.dataset.state = this.status;
    this.button.setAttribute('aria-label', BUTTON_LABELS[this.status]);
  }

  private saveTake() {
    const frames = this.chunks.reduce((n, c) => n + c[0].length, 0);
    if (!frames) return;
    const sampleRate = this.engine.ctx.sampleRate;
    const blob = encodeWav(this.chunks, sampleRate);
    this.chunks = [];
    const url = URL.createObjectURL(blob);
    const n = ++this.takeCount;

    const item = document.createElement('li');
    item.className = 'take';
    item.innerHTML = `
      <div class="take-head"><strong>Take ${n}</strong><span class="muted small">${formatTime(frames / sampleRate)}</span></div>
      <audio controls preload="metadata" src="${url}"></audio>
      <div class="take-actions">
        <a href="${url}" download="soundbox-take-${n}.wav">Download .wav</a>
        <button class="small">Delete</button>
      </div>`;
    item.querySelector('button')!.addEventListener('click', () => {
      URL.revokeObjectURL(url);
      item.remove();
      this.empty.hidden = this.list.children.length > 0;
    });
    this.list.prepend(item);
    this.empty.hidden = true;
  }
}
