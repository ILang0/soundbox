// Rotary knob: drag up/down, scroll, or use arrow keys. Hold Shift for fine
// control. Double-click resets to the default.

import type { KnobSpec } from './rig';

export interface Knob {
  readonly el: HTMLElement;
  readonly value: number;
  set(value: number): void;
}

export interface KnobOptions extends KnobSpec {
  value?: number;
  onChange?: (value: number) => void;
}

let nextId = 0;

export function createKnob({ label, min, max, step, def, value = def, unit = '', hint = '', onChange }: KnobOptions): Knob {
  const el = document.createElement('div');
  el.className = 'knob';
  if (hint) el.title = `${hint}\nDrag up/down · double-click to reset`;
  const labelId = `knob-${nextId++}`;
  el.innerHTML = `
    <div class="knob-dial" role="slider" tabindex="0" aria-labelledby="${labelId}"
         aria-valuemin="${min}" aria-valuemax="${max}">
      <div class="knob-cap"></div>
      <div class="knob-pointer"></div>
    </div>
    <div class="knob-value"></div>
    <div class="knob-label" id="${labelId}">${label}</div>`;
  const dial = el.querySelector<HTMLElement>('.knob-dial')!;
  const readout = el.querySelector<HTMLElement>('.knob-value')!;
  const decimals = step < 1 ? 1 : 0;
  const range = max - min;
  let current = value;

  const format = (v: number) => `${v.toFixed(decimals)}${unit ? ` ${unit}` : ''}`;

  function render() {
    dial.style.setProperty('--frac', String((current - min) / range));
    dial.setAttribute('aria-valuenow', String(current));
    dial.setAttribute('aria-valuetext', format(current));
    readout.textContent = format(current);
  }

  function update(v: number, emit: boolean) {
    const snapped = Math.min(max, Math.max(min, Math.round(v / step) * step));
    const next = Number(snapped.toFixed(4));
    if (next === current) return;
    current = next;
    render();
    if (emit) onChange?.(current);
  }

  let drag: { y: number; v: number } | null = null;
  dial.addEventListener('pointerdown', (e) => {
    dial.setPointerCapture(e.pointerId);
    drag = { y: e.clientY, v: current };
    el.classList.add('active');
  });
  dial.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const fine = e.shiftKey ? 0.2 : 1;
    update(drag.v + ((drag.y - e.clientY) / 160) * range * fine, true);
  });
  const endDrag = () => {
    drag = null;
    el.classList.remove('active');
  };
  dial.addEventListener('pointerup', endDrag);
  dial.addEventListener('pointercancel', endDrag);

  dial.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      update(current - Math.sign(e.deltaY) * (range / (e.shiftKey ? 200 : 50)), true);
    },
    { passive: false },
  );

  dial.addEventListener('keydown', (e) => {
    const small = Math.max(step, range / 100);
    const moves: Record<string, number> = { ArrowUp: small, ArrowRight: small, ArrowDown: -small, ArrowLeft: -small, PageUp: small * 10, PageDown: -small * 10 };
    if (e.key in moves) update(current + moves[e.key], true);
    else if (e.key === 'Home') update(min, true);
    else if (e.key === 'End') update(max, true);
    else return;
    e.preventDefault();
  });

  dial.addEventListener('dblclick', () => update(def, true));

  render();
  return {
    el,
    set: (v) => update(v, false),
    get value() {
      return current;
    },
  };
}
