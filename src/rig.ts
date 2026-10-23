// The pedalboard, in signal order. Knob values are what the player sees;
// engine.ts maps them onto real audio parameters.
//
// Unit and knob ids are derived from this list as types, so a typo like
// engine.set('amp', 'gian', 5) or a preset knob that doesn't exist fails to compile.

export interface KnobSpec<P extends string = string> {
  id: P;
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  unit?: string;
  hint?: string;
}

export interface UnitSpec<U extends string = string, P extends string = string> {
  id: U;
  name: string;
  kind: 'pedal' | 'amp';
  color?: string;
  blurb: string;
  knobs: readonly KnobSpec<P>[];
}

const tenKnob = <P extends string>(id: P, label: string, def: number, hint: string) =>
  ({ id, label, min: 0, max: 10, step: 0.1, def, hint }) satisfies KnobSpec<P>;

export const RIG = [
  {
    id: 'gate',
    name: 'Noise Gate',
    kind: 'pedal',
    color: '#56677a',
    blurb: 'Silences hum and hiss between notes.',
    knobs: [{ id: 'threshold', label: 'Threshold', min: -80, max: -20, step: 1, def: -50, unit: 'dB', hint: 'Higher cuts more noise, but can chop off quiet notes.' }],
  },
  {
    id: 'drive',
    name: 'Overdrive',
    kind: 'pedal',
    color: '#2f9a4a',
    blurb: 'Adds grit and sustain before the amp.',
    knobs: [
      tenKnob('drive', 'Drive', 4, 'How much grit the pedal adds.'),
      tenKnob('tone', 'Tone', 5, 'Darker ← → brighter.'),
      tenKnob('level', 'Level', 5, 'How hard the pedal pushes the amp.'),
    ],
  },
  {
    id: 'amp',
    name: 'Amp',
    kind: 'amp',
    blurb: 'The heart of your tone. Gain sets how clean or dirty it is.',
    knobs: [
      tenKnob('gain', 'Gain', 3, 'Low = clean, high = distorted.'),
      tenKnob('bass', 'Bass', 5, 'Low end. Too much gets muddy.'),
      tenKnob('mid', 'Mid', 5, 'Body and punch. Turn up to cut through.'),
      tenKnob('treble', 'Treble', 5, 'Brightness and bite.'),
      tenKnob('volume', 'Volume', 5, 'Overall loudness.'),
    ],
  },
  {
    id: 'chorus',
    name: 'Chorus',
    kind: 'pedal',
    color: '#2f78c0',
    blurb: 'Shimmery, doubled sound. Lovely on clean chords.',
    knobs: [
      { id: 'rate', label: 'Rate', min: 0.1, max: 5, step: 0.1, def: 1, unit: 'Hz', hint: 'Speed of the wobble.' },
      tenKnob('depth', 'Depth', 4, 'How wide the wobble is.'),
      tenKnob('mix', 'Mix', 5, 'How much effect you hear.'),
    ],
  },
  {
    id: 'delay',
    name: 'Delay',
    kind: 'pedal',
    color: '#c39a1e',
    blurb: 'Repeats what you play, like an echo.',
    knobs: [
      { id: 'time', label: 'Time', min: 50, max: 1000, step: 10, def: 350, unit: 'ms', hint: 'Gap between each echo.' },
      tenKnob('feedback', 'Repeats', 3.5, 'How many echoes before they fade.'),
      tenKnob('mix', 'Mix', 3, 'How loud the echoes are.'),
    ],
  },
  {
    id: 'reverb',
    name: 'Reverb',
    kind: 'pedal',
    color: '#7c55e0',
    blurb: 'Puts you in a room, a hall, or a cathedral.',
    knobs: [tenKnob('size', 'Size', 4, 'Small room ← → huge hall.'), tenKnob('mix', 'Mix', 2.5, 'How much space you hear.')],
  },
] as const satisfies readonly UnitSpec[];

type RigUnit = (typeof RIG)[number];
export type UnitId = RigUnit['id'];
export type ParamOf<U extends UnitId> = Extract<RigUnit, { id: U }>['knobs'][number]['id'];

export interface UnitSettings<U extends UnitId> {
  on: boolean;
  knobs: Record<ParamOf<U>, number>;
}
export type Units = { [U in UnitId]: UnitSettings<U> };
export type UnitPatch = { [U in UnitId]?: { on?: boolean; knobs?: Partial<Record<ParamOf<U>, number>> } };

export const UNIT_IDS: readonly UnitId[] = RIG.map((u) => u.id);

export function unitSpec<U extends UnitId>(id: U): UnitSpec<U, ParamOf<U>> {
  return RIG.find((u) => u.id === id) as unknown as UnitSpec<U, ParamOf<U>>;
}

// Full settings for every unit: patch values on top of the defaults.
// Pedals a patch doesn't switch on stay off.
export function unitsForPreset(patch: UnitPatch): Units {
  const settings = <U extends UnitId>(id: U): UnitSettings<U> => {
    const spec = unitSpec(id);
    const p = patch[id];
    const defaults = Object.fromEntries(spec.knobs.map((k) => [k.id, k.def])) as Record<ParamOf<U>, number>;
    return { on: p?.on ?? spec.kind === 'amp', knobs: { ...defaults, ...p?.knobs } };
  };
  return Object.fromEntries(UNIT_IDS.map((id) => [id, settings(id)])) as Units;
}
