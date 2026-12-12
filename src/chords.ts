// Chord sheets: recognising chords in pasted text, transposing them, and
// working out a fingering diagram for each chord.

// The spelling guitarists most often see for each note.
const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const NATURALS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export interface Chord {
  root: number; // 0 = C … 11 = B
  quality: string; // everything after the root: "m7", "sus4", ""
  bass: number | null; // slash-chord bass note
  text: string; // as written in the sheet
}

const CHORD_RE = /^([A-G])([#b♯♭]?)((?:maj|min|dim|aug|sus|add|m|M|\d+|[#b♯♭]\d+|\+|°|ø|\(|\)|-)*)(?:\/([A-G])([#b♯♭]?))?$/;
// Things that sit on a chord line without being chords: bar lines, repeats, "N.C.".
const FILLER_RE = /^(\|+|\/|-+|–|%|\*+|\.+|\(?x\d+\)?|\d+x|n\.?c\.?|\(|\))$/i;
const SECTION_RE = /^(intro|verse|pre-?chorus|chorus|bridge|outro|solo|interlude|instrumental|hook|refrain|coda|break|riff)\b[\s\d]*[:.]?$/i;

const mod12 = (n: number) => ((n % 12) + 12) % 12;
const noteIndex = (letter: string, accidental: string) =>
  mod12(NATURALS[letter] + (accidental === '#' || accidental === '♯' ? 1 : accidental ? -1 : 0));

export function parseChord(text: string): Chord | null {
  const m = CHORD_RE.exec(text);
  if (!m) return null;
  return {
    root: noteIndex(m[1], m[2]),
    quality: m[3],
    bass: m[4] ? noteIndex(m[4], m[5]) : null,
    text,
  };
}

const isMinor = (quality: string) => /^(m(?!aj)|min|-)/.test(quality);

// G#m reads more naturally than Abm; everything else uses the common spelling.
const noteName = (index: number, minor = false) => (minor && mod12(index) === 8 ? 'G#' : NOTE_NAMES[mod12(index)]);

// Chords from sharp keys take sharps in their bass note: E/G#, not E/Ab.
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const SHARP_MAJORS = new Set([7, 2, 9, 4, 11, 6]); // G D A E B F#
const SHARP_MINORS = new Set([4, 11, 6, 1, 8, 3]); // Em Bm F#m C#m G#m D#m

// The chord as it should be shown after shifting by `shift` semitones.
export function chordName(chord: Chord, shift: number): string {
  if (shift === 0) return chord.text;
  const minor = isMinor(chord.quality);
  const root = mod12(chord.root + shift);
  let bass = '';
  if (chord.bass !== null) {
    const sharps = (minor ? SHARP_MINORS : SHARP_MAJORS).has(root);
    bass = `/${sharps ? SHARP_NAMES[mod12(chord.bass + shift)] : noteName(chord.bass + shift)}`;
  }
  return noteName(root, minor) + chord.quality + bass;
}

// ---------- Sheets ----------

export interface ChordToken {
  col: number;
  text: string;
  chord: Chord | null;
}

export type Line =
  | { kind: 'blank' }
  | { kind: 'section'; text: string }
  | { kind: 'lyrics'; text: string }
  | { kind: 'chords'; tokens: ChordToken[] };

function chordTokens(line: string): ChordToken[] | null {
  const tokens: ChordToken[] = [];
  let chords = 0;
  for (const m of line.matchAll(/\S+/g)) {
    const chord = parseChord(m[0]);
    if (chord) chords++;
    else if (!FILLER_RE.test(m[0])) return null;
    tokens.push({ col: m.index, text: m[0], chord });
  }
  return chords > 0 ? tokens : null;
}

// ChordPro puts chords inline: "Some [G]lyric [D]here". Split that into a
// chord line and a lyric line so every sheet is shown the same way.
function splitInline(line: string): Line[] | null {
  const tokens: ChordToken[] = [];
  let lyric = '';
  let chordEnd = 0; // first free column on the chord line
  let last = 0;
  let found = false;
  for (const m of line.matchAll(/\[([^\]]+)\]/g)) {
    const chord = parseChord(m[1].trim());
    if (!chord) continue;
    found = true;
    lyric += line.slice(last, m.index);
    last = m.index + m[0].length;
    if (lyric.length < chordEnd) lyric = lyric.padEnd(chordEnd);
    tokens.push({ col: lyric.length, text: chord.text, chord });
    chordEnd = lyric.length + chord.text.length + 1;
  }
  if (!found) return null;
  lyric += line.slice(last);
  const out: Line[] = [{ kind: 'chords', tokens }];
  if (lyric.trim()) out.push({ kind: 'lyrics', text: lyric.trimEnd() });
  return out;
}

const DIRECTIVE_SECTIONS: Record<string, string> = { soc: 'Chorus', start_of_chorus: 'Chorus', sov: 'Verse', start_of_verse: 'Verse', sob: 'Bridge', start_of_bridge: 'Bridge' };

// A strumming pattern as copied from a chord site: which song parts it covers,
// its tempo, and the counts ("1", "&", "2", …). The site's up and down arrows are
// pictures, so they never arrive with the text.
export interface StrumPattern {
  label: string;
  bpm: number | null;
  slots: string[];
}

export interface Sheet {
  lines: Line[];
  strums: StrumPattern[];
}

const CHORD_LIST_NOISE_RE = /^(guitar|ukulele|piano|collapse|expand)$/i;
const STRUM_HEADING_RE = /^strumming(\s+patterns?)?:?$/i;
const STRUM_LABEL_RE = /^(.*?)[\s,]*\b(\d{2,3})\s*bpm$/i;
const COUNT_RE = /^(1[0-6]|[1-9]|&|\+|e|a)$/i;

const countTokens = (line: string): string[] | null => {
  const tokens = line.split(/\s+/);
  return tokens.every((t) => COUNT_RE.test(t)) ? tokens : null;
};

// Reads the block under a "Strumming pattern" heading. Returns the patterns and
// the index of the first line after the block.
function readStrums(rows: string[], from: number): { strums: StrumPattern[]; next: number } {
  const strums: StrumPattern[] = [];
  let current: StrumPattern | null = null;
  let i = from;
  for (; i < rows.length; i++) {
    const row = rows[i].trim();
    // Buttons on the page ("Edit") come along as stray lines.
    if (!row || /no strumming pattern/i.test(row) || /^(edit|play|pause)$/i.test(row)) continue;
    const counts = countTokens(row);
    if (counts) {
      if (!current) strums.push((current = { label: '', bpm: null, slots: [] }));
      current.slots.push(...counts);
      continue;
    }
    const labelled = STRUM_LABEL_RE.exec(row);
    // A label without a tempo still counts if beat counts follow it.
    const nextRow = rows.slice(i + 1).find((r) => r.trim())?.trim() ?? '';
    if (!labelled && !countTokens(nextRow)) break;
    strums.push((current = { label: labelled ? labelled[1].trim() : row, bpm: labelled ? Number(labelled[2]) : null, slots: [] }));
  }
  return { strums: strums.filter((p) => p.slots.length > 0), next: i };
}

// Understands chords written above the lyrics (as on most chord sites) and
// ChordPro. Anything it doesn't recognise is kept as a plain line.
export function parseSheet(text: string): Sheet {
  const lines: Line[] = [];
  const strums: StrumPattern[] = [];
  const push = (line: Line) => {
    const prev = lines[lines.length - 1];
    if (line.kind === 'blank' && (!prev || prev.kind === 'blank')) return;
    lines.push(line);
  };

  const rows = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/ /g, ' ').split('\n');
  for (let i = 0; i < rows.length; i++) {
    const line = rows[i].trimEnd();
    const trimmed = line.trim();
    if (!trimmed) {
      push({ kind: 'blank' });
      continue;
    }

    // Chord sites list every chord under a "Chords" heading, sometimes with instrument
    // tabs in between; the diagrams already cover that.
    if (/^chords:?$/i.test(trimmed)) {
      const listed = (row: string) => !row || CHORD_LIST_NOISE_RE.test(row) || parseChord(row) !== null;
      let end = i;
      let chords = 0;
      while (end + 1 < rows.length && listed(rows[end + 1].trim())) if (parseChord(rows[++end].trim())) chords++;
      if (chords > 0) {
        i = end;
        continue;
      }
    }
    if (STRUM_HEADING_RE.test(trimmed)) {
      const block = readStrums(rows, i + 1);
      strums.push(...block.strums);
      i = block.next - 1;
      continue;
    }

    const directive = /^\{\s*(\w+)\s*(?::\s*(.*?))?\s*\}$/.exec(trimmed);
    if (directive) {
      const name = directive[1].toLowerCase();
      if (['c', 'ci', 'comment', 'comment_italic'].includes(name) && directive[2]) push({ kind: 'section', text: directive[2] });
      else if (name in DIRECTIVE_SECTIONS) push({ kind: 'section', text: directive[2] || DIRECTIVE_SECTIONS[name] });
      continue;
    }

    const bracketed = /^\[([^\]]+)\]$/.exec(trimmed);
    if (bracketed && !parseChord(bracketed[1].trim())) {
      push({ kind: 'section', text: bracketed[1].trim() });
      continue;
    }
    if (SECTION_RE.test(trimmed)) {
      push({ kind: 'section', text: trimmed.replace(/[:.]$/, '') });
      continue;
    }

    const inline = splitInline(line);
    if (inline) {
      inline.forEach(push);
      continue;
    }

    const tokens = chordTokens(line);
    push(tokens ? { kind: 'chords', tokens } : { kind: 'lyrics', text: line });
  }

  while (lines[0]?.kind === 'blank') lines.shift();
  while (lines[lines.length - 1]?.kind === 'blank') lines.pop();
  return { lines, strums };
}

// Title and artist from ChordPro directives, when the sheet has them.
export function sheetMeta(text: string): { title?: string; artist?: string } {
  const find = (names: string) => new RegExp(`^\\{\\s*(?:${names})\\s*:\\s*(.*?)\\s*\\}$`, 'im').exec(text)?.[1];
  return { title: find('title|t'), artist: find('artist|subtitle|st') };
}

// Every different chord in the sheet, in the order it first appears.
export function uniqueChords(lines: Line[]): Chord[] {
  const seen = new Map<string, Chord>();
  for (const line of lines) {
    if (line.kind !== 'chords') continue;
    for (const { chord } of line.tokens) if (chord && !seen.has(chord.text)) seen.set(chord.text, chord);
  }
  return [...seen.values()];
}

// ---------- Fingerings ----------

type Frets = (number | null)[]; // low E → high e; null = don't play the string

export interface Fingering {
  frets: Frets;
  barre: boolean;
  // Set when the exact chord isn't in the chart and a simpler one is shown instead.
  playAs: string | null;
}

type ShapeType = 'maj' | 'm' | '7' | 'm7' | 'maj7' | 'sus4' | 'sus2' | '5' | 'dim' | '6' | 'add9';

// Movable shapes, as offsets from the fret where the root sits.
const E_SHAPES: Partial<Record<ShapeType, Frets>> = {
  maj: [0, 2, 2, 1, 0, 0],
  m: [0, 2, 2, 0, 0, 0],
  '7': [0, 2, 0, 1, 0, 0],
  m7: [0, 2, 0, 0, 0, 0],
  maj7: [0, 2, 1, 1, 0, 0],
  sus4: [0, 2, 2, 2, 0, 0],
  '5': [0, 2, 2, null, null, null],
};
const A_SHAPES: Partial<Record<ShapeType, Frets>> = {
  maj: [null, 0, 2, 2, 2, 0],
  m: [null, 0, 2, 2, 1, 0],
  '7': [null, 0, 2, 0, 2, 0],
  m7: [null, 0, 2, 0, 1, 0],
  maj7: [null, 0, 2, 1, 2, 0],
  sus4: [null, 0, 2, 2, 3, 0],
  sus2: [null, 0, 2, 2, 0, 0],
  '5': [null, 0, 2, 2, null, null],
  dim: [null, 0, 1, 2, 1, null],
  '6': [null, 0, 2, 2, 2, 2],
};

const frets = (s: string): Frets => [...s].map((c) => (c === 'x' ? null : Number(c)));

// The open chords beginners learn first, which beat the movable shapes.
const OPEN_CHORDS: Record<string, Frets> = {
  '0:maj': frets('x32010'), '0:7': frets('x32310'), '0:maj7': frets('x32000'), '0:sus4': frets('x33011'), '0:sus2': frets('x30010'), '0:add9': frets('x32030'), '0:6': frets('x32210'),
  '2:maj': frets('xx0232'), '2:m': frets('xx0231'), '2:7': frets('xx0212'), '2:maj7': frets('xx0222'), '2:m7': frets('xx0211'), '2:sus2': frets('xx0230'), '2:sus4': frets('xx0233'), '2:6': frets('xx0202'), '2:5': frets('xx023x'),
  '4:m7': frets('022030'), '4:add9': frets('022102'), '4:6': frets('022120'),
  '5:maj7': frets('xx3210'),
  '7:maj': frets('320003'), '7:7': frets('320001'), '7:maj7': frets('320002'), '7:sus4': frets('330013'), '7:6': frets('320000'), '7:add9': frets('320203'),
  '9:add9': frets('x02420'),
  '11:7': frets('x21202'),
};

const EXACT_TYPES: Record<string, ShapeType> = {
  '': 'maj', maj: 'maj', M: 'maj',
  m: 'm', min: 'm', '-': 'm',
  '7': '7', m7: 'm7', min7: 'm7', '-7': 'm7',
  maj7: 'maj7', M7: 'maj7',
  sus4: 'sus4', sus: 'sus4', sus2: 'sus2',
  '5': '5', dim: 'dim', '°': 'dim', '6': '6', add9: 'add9',
};
const TYPE_SUFFIX: Record<ShapeType, string> = { maj: '', m: 'm', '7': '7', m7: 'm7', maj7: 'maj7', sus4: 'sus4', sus2: 'sus2', '5': '5', dim: 'dim', '6': '6', add9: 'add9' };

// The closest chord we can draw for a quality we have no shape for.
function simplerType(quality: string): ShapeType {
  if (/dim|°/.test(quality)) return 'dim';
  const seventh = /7|9|11|13/.test(quality);
  if (isMinor(quality)) return seventh ? 'm7' : 'm';
  if (/^(maj|M)/.test(quality)) return seventh ? 'maj7' : 'maj';
  return seventh ? '7' : 'maj';
}

function shapeFor(root: number, type: ShapeType): Fingering | null {
  const open = OPEN_CHORDS[`${root}:${type}`];
  if (open) return { frets: open, barre: false, playAs: null };

  const candidates: { fret: number; shape: Frets }[] = [];
  if (E_SHAPES[type]) candidates.push({ fret: mod12(root - 4), shape: E_SHAPES[type] });
  if (A_SHAPES[type]) candidates.push({ fret: mod12(root - 9), shape: A_SHAPES[type] });
  if (!candidates.length) return null;
  const best = candidates.reduce((a, b) => (b.fret < a.fret ? b : a));
  return { frets: best.shape.map((o) => (o === null ? null : o + best.fret)), barre: best.fret > 0, playAs: null };
}

// How to finger a chord once it has been shifted by `shift` semitones.
export function fingering(chord: Chord, shift: number): Fingering {
  const root = mod12(chord.root + shift);
  const quality = chord.quality.replace(/[()]/g, '');
  const exact = EXACT_TYPES[quality];
  const exactShape = exact && shapeFor(root, exact);
  if (exactShape) return exactShape;

  // A known type with no shape at this root (add9 away from the open chords) is still major.
  const type = exact ? 'maj' : simplerType(quality);
  const shape = shapeFor(root, type) ?? shapeFor(root, 'maj')!;
  return { ...shape, playAs: noteName(root, type === 'm' || type === 'm7') + TYPE_SUFFIX[type] };
}

// A small fretboard diagram: vertical strings (low E on the left), four frets.
export function diagramSvg({ frets: positions, barre }: Fingering): string {
  const fretted = positions.filter((f): f is number => f !== null && f > 0);
  const lowest = Math.min(...fretted);
  const base = Math.max(...fretted, 0) <= 4 ? 1 : lowest;
  const x = (string: number) => 12 + string * 10;
  const y = (fret: number) => 20 + (fret - base + 0.5) * 13;
  const parts: string[] = [];

  for (let s = 0; s < 6; s++) parts.push(`<line x1="${x(s)}" y1="20" x2="${x(s)}" y2="72" class="cd-line"/>`);
  for (let f = 0; f <= 4; f++) parts.push(`<line x1="12" y1="${20 + f * 13}" x2="62" y2="${20 + f * 13}" class="${f === 0 && base === 1 ? 'cd-nut' : 'cd-line'}"/>`);
  if (base > 1) parts.push(`<text x="66" y="${y(base) + 3}" class="cd-fret">${base}fr</text>`);

  // One finger laid across every string at the lowest fret.
  const barred = barre && positions.filter((f) => f === lowest).length >= 2;
  if (barred) {
    const first = positions.indexOf(lowest);
    const last = positions.lastIndexOf(lowest);
    parts.push(`<rect x="${x(first) - 4}" y="${y(lowest) - 4}" width="${x(last) - x(first) + 8}" height="8" rx="4" class="cd-dot"/>`);
  }
  positions.forEach((f, s) => {
    if (f === null) parts.push(`<text x="${x(s)}" y="14" class="cd-mark">×</text>`);
    else if (f === 0) parts.push(`<circle cx="${x(s)}" cy="11" r="3" class="cd-open"/>`);
    else if (!(barred && f === lowest)) parts.push(`<circle cx="${x(s)}" cy="${y(f)}" r="4" class="cd-dot"/>`);
  });
  return `<svg viewBox="0 0 84 78" class="chord-diagram" aria-hidden="true">${parts.join('')}</svg>`;
}
