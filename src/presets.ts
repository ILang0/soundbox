import type { UnitPatch } from './rig';

// Starting points for common styles. Anything a preset leaves out uses the
// default from rig.ts.

export interface Preset {
  id: string;
  name: string;
  emoji: string;
  description: string;
  units: UnitPatch;
}

export const PRESETS: readonly Preset[] = [
  {
    id: 'clean',
    name: 'Clean & Bright',
    emoji: '✨',
    description: 'Sparkly and clear. Great for chords.',
    units: {
      amp: { knobs: { gain: 2, bass: 5, mid: 4.5, treble: 6.5, volume: 6 } },
      reverb: { on: true, knobs: { size: 3.5, mix: 2.5 } },
    },
  },
  {
    id: 'blues',
    name: 'Warm Blues',
    emoji: '🎷',
    description: 'Smooth and a little hairy. Reacts to how hard you pick.',
    units: {
      gate: { on: true, knobs: { threshold: -50 } },
      drive: { on: true, knobs: { drive: 2, tone: 4.5, level: 4.5 } },
      amp: { knobs: { gain: 3, bass: 5, mid: 6, treble: 4.5, volume: 5 } },
      reverb: { on: true, knobs: { size: 4, mix: 2 } },
    },
  },
  {
    id: 'rock',
    name: 'Classic Rock',
    emoji: '🤘',
    description: 'Crunchy power chords and riffs.',
    units: {
      gate: { on: true, knobs: { threshold: -48 } },
      amp: { knobs: { gain: 6.5, bass: 5, mid: 7, treble: 6, volume: 5.5 } },
      reverb: { on: true, knobs: { size: 3, mix: 1.5 } },
    },
  },
  {
    id: 'heavy',
    name: 'Heavy',
    emoji: '🔥',
    description: 'Tight, high-gain distortion for big riffs.',
    units: {
      gate: { on: true, knobs: { threshold: -45 } },
      drive: { on: true, knobs: { drive: 1, tone: 7, level: 8 } },
      amp: { knobs: { gain: 8.5, bass: 5.5, mid: 4.5, treble: 6.5, volume: 5.5 } },
      reverb: { on: true, knobs: { size: 2.5, mix: 1 } },
    },
  },
  {
    id: 'lead',
    name: 'Solo Lead',
    emoji: '🎸',
    description: 'Singing sustain with echoes for solos.',
    units: {
      gate: { on: true, knobs: { threshold: -48 } },
      drive: { on: true, knobs: { drive: 1, tone: 5.5, level: 6 } },
      amp: { knobs: { gain: 7.5, bass: 5, mid: 7.5, treble: 5.5, volume: 6.5 } },
      delay: { on: true, knobs: { time: 380, feedback: 3, mix: 2.5 } },
      reverb: { on: true, knobs: { size: 5, mix: 2.5 } },
    },
  },
  {
    id: 'dreamy',
    name: 'Dreamy',
    emoji: '🌌',
    description: 'Washy chorus, long echoes and a huge hall.',
    units: {
      amp: { knobs: { gain: 2.5, bass: 5, mid: 4, treble: 6, volume: 5.5 } },
      chorus: { on: true, knobs: { rate: 0.6, depth: 5, mix: 5 } },
      delay: { on: true, knobs: { time: 480, feedback: 5.5, mix: 3.5 } },
      reverb: { on: true, knobs: { size: 8, mix: 4.5 } },
    },
  },
];
