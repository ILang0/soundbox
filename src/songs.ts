// Play a song: a library of pasted chord sheets, shown with transposing,
// chord diagrams and auto-scroll, plus an optional recording to play along with.

import { deleteAudio, loadAudio, saveAudio } from './audio-store';
import { chordName, diagramSvg, fingering, parseSheet, sheetMeta, uniqueChords, type Chord, type Line, type StrumPattern } from './chords';
import { role } from './dom';
import { strumGridsFromHtml, type ImportedGrid, type Stroke, type StrokeMark } from './strum-import';

const STORAGE_KEY = 'soundbox:songs:v1';

// Chord sheets are copyrighted and the big sites offer no way to fetch them,
// so searching opens the site itself for the player to copy from.
const SEARCH_URLS: Record<string, (query: string) => string> = {
  ug: (q) => `https://www.ultimate-guitar.com/search.php?search_type=title&value=${encodeURIComponent(q)}`,
  web: (q) => `https://www.google.com/search?q=${encodeURIComponent(`${q} chords`)}`,
};

const EXAMPLE = {
  title: 'Amazing Grace',
  artist: 'Traditional',
  text: `[Verse 1]
G              G7        C         G
Amazing grace, how sweet the sound
     G                  D
That saved a wretch like me
  G              G7      C      G
I once was lost, but now am found
    Em        D     G
Was blind but now I see

[Verse 2]
G                    G7          C       G
'Twas grace that taught my heart to fear
    G                 D
And grace my fears relieved
    G             G7      C      G
How precious did that grace appear
    Em      D       G
The hour I first believed`,
};

interface Song {
  id: string;
  title: string;
  artist: string;
  text: string;
  transpose: number; // semitones from the original key
  audioName: string | null;
  loop: [number, number] | null; // seconds
  // One grid per strumming pattern in the sheet, in order.
  strumGrids: StrumGrid[];
  // Marks from before grids existed ("d" strum, "x" muted, "-" none per count); read once.
  legacyStrums?: string[];
}

// A strumming pattern as shown: its cells, and what the strumming hand does on each.
interface StrumGrid extends ImportedGrid {
  label: string;
  bpm: number | null;
}

const STROKE_GLYPHS: Record<Stroke, string> = { '-': '', d: '↓', u: '↑', x: '✕', p: '‖' };
const STROKE_NAMES: Record<Stroke, string> = { '-': 'not played', d: 'down-stroke', u: 'up-stroke', x: 'muted hit', p: 'pause' };
const MARK_GLYPHS: Record<StrokeMark, string> = { '.': '', '>': '>', m: '×' };
const MARK_NAMES: Record<StrokeMark, string> = { '.': '', '>': ', accented', m: ', palm-muted' };

// The strumming hand keeps moving: down on even cells, up on the ones between.
const naturalStroke = (cell: number): Stroke => (cell % 2 === 0 ? 'd' : 'u');
const labelledCounts = (counts: string[]) => counts.filter(Boolean).join(' ');

function isStrumGrid(g: unknown): g is StrumGrid {
  if (!g || typeof g !== 'object') return false;
  const { label, bpm, counts, strokes, marks } = g as Record<string, unknown>;
  return (
    typeof label === 'string' &&
    (bpm === null || typeof bpm === 'number') &&
    Array.isArray(counts) &&
    counts.every((c) => typeof c === 'string') &&
    typeof strokes === 'string' &&
    typeof marks === 'string' &&
    strokes.length === counts.length &&
    marks.length === counts.length &&
    /^[-duxp]*$/.test(strokes) &&
    /^[.>m]*$/.test(marks)
  );
}

interface Library {
  songs: Song[];
  currentId: string | null;
  scrollSpeed: number; // pixels per second
  textSize: number; // pixels
  volume: number;
}

const formatTime = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// Saved data may be from an older version or hand-edited, so only take values that fit.
function loadLibrary(): Library {
  const library: Library = { songs: [], currentId: null, scrollSpeed: 16, textSize: 16, volume: 0.7 };
  let saved: unknown;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
  } catch {
    return library;
  }
  if (!saved || typeof saved !== 'object') return library;
  const s = saved as Record<string, unknown>;
  if (typeof s.scrollSpeed === 'number') library.scrollSpeed = clamp(s.scrollSpeed, 4, 60);
  if (typeof s.textSize === 'number') library.textSize = clamp(s.textSize, 12, 28);
  if (typeof s.volume === 'number') library.volume = clamp(s.volume, 0, 1);
  if (Array.isArray(s.songs)) {
    for (const item of s.songs as Record<string, unknown>[]) {
      if (!item || typeof item.id !== 'string' || typeof item.title !== 'string' || typeof item.text !== 'string') continue;
      const loop = Array.isArray(item.loop) && typeof item.loop[0] === 'number' && typeof item.loop[1] === 'number' ? ([item.loop[0], item.loop[1]] as [number, number]) : null;
      library.songs.push({
        id: item.id,
        title: item.title,
        text: item.text,
        artist: typeof item.artist === 'string' ? item.artist : '',
        transpose: typeof item.transpose === 'number' ? clamp(Math.round(item.transpose), -11, 11) : 0,
        audioName: typeof item.audioName === 'string' ? item.audioName : null,
        loop,
        strumGrids: Array.isArray(item.strumGrids) ? item.strumGrids.filter(isStrumGrid) : [],
        legacyStrums: Array.isArray(item.strums) ? item.strums.filter((m): m is string => typeof m === 'string' && /^[-dx]*$/.test(m)) : undefined,
      });
    }
  }
  if (typeof s.currentId === 'string' && library.songs.some((song) => song.id === s.currentId)) library.currentId = s.currentId;
  return library;
}

export class SongsPanel {
  private readonly library = loadLibrary();
  private readonly audio = new Audio();
  private lines: Line[] = [];
  private editing: Song | null = null;
  // Strumming grids found in the HTML of the last paste into the editor.
  private pastedStrums: ImportedGrid[] | null = null;
  private audioUrl: string | null = null;
  private outputId = '';
  private scrolling = false;
  private scrollCarry = 0;
  private ticking = false;
  private lastTick = 0;
  private loopStart: number | null = null; // "Loop from here" pressed, waiting for the end
  private deleteArmed: ReturnType<typeof setTimeout> | null = null;

  private readonly list: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly editor: HTMLFormElement;
  private readonly viewer: HTMLElement;
  private readonly sheet: HTMLElement;
  private readonly diagrams: HTMLElement;
  private readonly el: <T extends HTMLElement = HTMLElement>(name: string) => T;

  constructor(
    root: HTMLElement,
    private readonly onTempo: (bpm: number) => void,
  ) {
    this.el = (name) => role(root, name);
    this.list = this.el('list');
    this.empty = this.el('empty');
    this.editor = this.el<HTMLFormElement>('editor');
    this.viewer = this.el('viewer');
    this.sheet = this.el('sheet');
    this.diagrams = this.el('diagrams');

    this.bindLibrary();
    this.bindViewer();
    this.bindAudio();

    this.el<HTMLInputElement>('scroll-speed').value = String(this.library.scrollSpeed);
    this.el<HTMLInputElement>('song-volume').value = String(this.library.volume);
    this.audio.volume = this.library.volume;
    this.audio.preload = 'metadata';
    this.sheet.style.setProperty('--sheet-size', `${this.library.textSize}px`);

    this.renderList();
    this.show();
  }

  // Send the recording to the same speakers or headphones as the guitar.
  setOutput(deviceId: string) {
    this.outputId = deviceId === 'default' ? '' : deviceId;
    this.audio.setSinkId?.(this.outputId).catch(() => {
      // Device gone or not allowed: the recording stays on the default output.
    });
  }

  private get current(): Song | null {
    return this.library.songs.find((song) => song.id === this.library.currentId) ?? null;
  }

  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.library));
    } catch {
      // Not fatal; the song list just won't survive a reload.
    }
  }

  // ---------- Library ----------

  private bindLibrary() {
    const query = this.el<HTMLInputElement>('query');
    this.el('search').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = query.value.trim();
      if (!q) return;
      window.open(SEARCH_URLS[this.el<HTMLSelectElement>('site').value](q), '_blank', 'noopener');
      // Have the editor waiting, so coming back and pasting is one step.
      if (this.editor.hidden) this.openEditor(null, q);
    });

    this.el('new').addEventListener('click', () => this.openEditor(null));
    this.el('example').addEventListener('click', () => this.addSong(EXAMPLE.title, EXAMPLE.artist, EXAMPLE.text));
    this.el('cancel').addEventListener('click', () => this.show());

    const title = this.el<HTMLInputElement>('edit-title');
    const artist = this.el<HTMLInputElement>('edit-artist');
    const text = this.el<HTMLTextAreaElement>('edit-text');
    // Copying from a chord site also puts the page's HTML on the clipboard, and
    // that is where the strumming arrows are. The text itself pastes as usual.
    text.addEventListener('paste', (e) => {
      const grids = strumGridsFromHtml(e.clipboardData?.getData('text/html') ?? '');
      if (!grids.length) return;
      this.pastedStrums = grids;
      const note = this.el('import-note');
      note.textContent = `Found the strumming arrows for ${grids.length} pattern${grids.length === 1 ? '' : 's'} ✓`;
      note.hidden = false;
    });
    text.addEventListener('input', () => {
      const meta = sheetMeta(text.value);
      if (!title.value && meta.title) title.value = meta.title;
      if (!artist.value && meta.artist) artist.value = meta.artist;
    });
    this.editor.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!title.value.trim() || !text.value.trim()) return;
      if (this.editing) {
        Object.assign(this.editing, { title: title.value.trim(), artist: artist.value.trim(), text: text.value });
        this.syncStrums(this.editing, parseSheet(text.value).strums, this.pastedStrums);
        this.save();
        this.renderList();
        this.show();
      } else {
        this.addSong(title.value.trim(), artist.value.trim(), text.value);
      }
    });
  }

  private addSong(title: string, artist: string, text: string) {
    const song: Song = { id: crypto.randomUUID(), title, artist, text, transpose: 0, audioName: null, loop: null, strumGrids: [] };
    this.syncStrums(song, parseSheet(text).strums, this.pastedStrums);
    this.library.songs.push(song);
    this.select(song.id);
  }

  private select(id: string) {
    this.library.currentId = id;
    this.save();
    this.renderList();
    this.show();
  }

  private renderList() {
    this.list.replaceChildren(
      ...this.library.songs.map((song) => {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.className = 'song-item';
        button.setAttribute('aria-pressed', String(song.id === this.library.currentId));
        const name = document.createElement('span');
        name.className = 'song-item-title';
        name.textContent = song.title;
        const by = document.createElement('span');
        by.className = 'muted small';
        by.textContent = song.artist;
        button.append(name, by);
        button.addEventListener('click', () => this.select(song.id));
        item.append(button);
        return item;
      }),
    );
  }

  private openEditor(song: Song | null, title = '') {
    this.stopPlayback();
    this.editing = song;
    this.pastedStrums = null;
    this.el('import-note').hidden = true;
    this.el<HTMLInputElement>('edit-title').value = song?.title ?? title;
    this.el<HTMLInputElement>('edit-artist').value = song?.artist ?? '';
    this.el<HTMLTextAreaElement>('edit-text').value = song?.text ?? '';
    this.viewer.hidden = true;
    this.empty.hidden = true;
    this.editor.hidden = false;
    (song || title ? this.el('edit-text') : this.el('edit-title')).focus();
  }

  // Shows the current song, or the empty state when there isn't one.
  private show() {
    this.stopPlayback();
    this.editing = null;
    this.pastedStrums = null;
    this.editor.hidden = true;
    const song = this.current;
    this.viewer.hidden = !song;
    this.empty.hidden = !!song;
    if (!song) return;

    this.el('title').textContent = song.title;
    this.el('artist').textContent = song.artist;
    const sheet = parseSheet(song.text);
    this.lines = sheet.lines;
    this.syncStrums(song, sheet.strums, null);
    this.renderStrums(song);
    this.renderSheet();
    this.sheet.scrollTop = 0;
    void this.attachAudio(song);
  }

  // ---------- Viewer ----------

  private bindViewer() {
    this.el('edit').addEventListener('click', () => this.current && this.openEditor(this.current));

    // Deleting takes two clicks, so a stray one can't lose a song.
    const del = this.el('delete');
    del.addEventListener('click', () => {
      const song = this.current;
      if (!song) return;
      if (!this.deleteArmed) {
        del.textContent = 'Really delete?';
        this.deleteArmed = setTimeout(() => this.disarmDelete(), 3000);
        return;
      }
      this.disarmDelete();
      this.library.songs = this.library.songs.filter((s) => s.id !== song.id);
      this.library.currentId = this.library.songs[0]?.id ?? null;
      void deleteAudio(song.id).catch(() => {});
      this.save();
      this.renderList();
      this.show();
    });

    const transpose = (by: number | null) => {
      const song = this.current;
      if (!song) return;
      song.transpose = by === null ? 0 : (song.transpose + by) % 12;
      this.save();
      this.renderSheet();
    };
    this.el('down').addEventListener('click', () => transpose(-1));
    this.el('up').addEventListener('click', () => transpose(1));
    this.el('shift').addEventListener('click', () => transpose(null));

    this.el('scroll').addEventListener('click', () => this.setScrolling(!this.scrolling));
    const speed = this.el<HTMLInputElement>('scroll-speed');
    speed.addEventListener('input', () => {
      this.library.scrollSpeed = Number(speed.value);
      this.save();
    });

    const resize = (by: number) => {
      this.library.textSize = clamp(this.library.textSize + by, 12, 28);
      this.sheet.style.setProperty('--sheet-size', `${this.library.textSize}px`);
      this.save();
    };
    this.el('smaller').addEventListener('click', () => resize(-2));
    this.el('bigger').addEventListener('click', () => resize(2));
  }

  private disarmDelete() {
    if (this.deleteArmed) clearTimeout(this.deleteArmed);
    this.deleteArmed = null;
    this.el('delete').textContent = 'Delete';
  }

  // Pasted text only ever goes in through textContent, never as HTML.
  private renderSheet() {
    const song = this.current;
    if (!song) return;
    const shift = song.transpose;
    this.el('shift').textContent = shift === 0 ? 'Original' : `${shift > 0 ? '+' : '−'}${Math.abs(shift)}`;

    this.sheet.replaceChildren(
      ...this.lines.map((line) => {
        const el = document.createElement('div');
        el.className = `line ${line.kind}`;
        if (line.kind === 'section' || line.kind === 'lyrics') {
          el.textContent = line.text;
        } else if (line.kind === 'chords') {
          // Keep each chord over its word, nudging right only if a longer name needs room.
          let col = 0;
          for (const token of line.tokens) {
            const text = token.chord ? chordName(token.chord, shift) : token.text;
            const pad = Math.max(token.col - col, col > 0 ? 1 : 0);
            if (pad) el.append(' '.repeat(pad));
            const span = document.createElement('span');
            span.textContent = text;
            if (token.chord) span.className = 'chord';
            el.append(span);
            col += pad + text.length;
          }
        }
        return el;
      }),
    );

    const shown = new Set<string>();
    const cards: HTMLElement[] = [];
    for (const chord of uniqueChords(this.lines)) {
      const name = chordName(chord, shift);
      if (shown.has(name)) continue;
      shown.add(name);
      cards.push(this.chordCard(chord, name, shift));
    }
    this.diagrams.replaceChildren(...cards);
  }

  private chordCard(chord: Chord, name: string, shift: number): HTMLElement {
    const shape = fingering(chord, shift);
    const card = document.createElement('figure');
    card.className = 'chord-card';
    card.innerHTML = diagramSvg(shape);
    const caption = document.createElement('figcaption');
    caption.textContent = name;
    card.append(caption);
    // Slash chords and unusual ones show the nearest chord we can draw.
    const playAs = shape.playAs ?? (chord.bass !== null ? name.split('/')[0] : null);
    if (playAs) {
      const note = document.createElement('small');
      note.className = 'muted';
      note.textContent = `play ${playAs}`;
      card.append(note);
    }
    return card;
  }

  // Brings a song's strumming grids in line with the patterns in its sheet.
  // Arrows read from a paste win; otherwise a grid the player already has is
  // kept as long as its counts still match; otherwise it starts unmarked.
  private syncStrums(song: Song, patterns: StrumPattern[], pasted: ImportedGrid[] | null) {
    const legacy = song.legacyStrums;
    song.strumGrids = patterns.map((pattern, i) => {
      const wanted = pattern.slots.join(' ');
      const head = { label: pattern.label, bpm: pattern.bpm };
      const fromPaste = pasted?.[i];
      if (fromPaste && labelledCounts(fromPaste.counts) === wanted) return { ...head, ...fromPaste };
      const kept = song.strumGrids[i];
      if (kept && labelledCounts(kept.counts) === wanted) return { ...kept, ...head };
      const old = legacy?.[i]?.length === pattern.slots.length ? legacy[i] : null;
      const strokes = old ? [...old].map((m, cell) => (m === 'd' ? naturalStroke(cell) : m)).join('') : '-'.repeat(pattern.slots.length);
      return { ...head, counts: pattern.slots, strokes, marks: '.'.repeat(pattern.slots.length) };
    });
    delete song.legacyStrums;
  }

  // One card per strumming pattern. Every cell is a button, so a pattern that
  // came through without its arrows (or with a wrong one) can be marked by hand.
  private renderStrums(song: Song) {
    const grids = song.strumGrids;
    const hint = this.el('strum-hint');
    const showHint = () => (hint.hidden = !grids.length || grids.some((g) => /[^-]/.test(g.strokes)));

    const strip = this.el('strums');
    strip.hidden = !grids.length;
    strip.replaceChildren(
      ...grids.map((grid) => {
        const card = document.createElement('div');
        card.className = 'strum-card';
        const head = document.createElement('div');
        head.className = 'strum-head';
        const label = document.createElement('span');
        label.textContent = grid.label || 'Strumming';
        head.append(label);
        if (grid.bpm) {
          const bpm = grid.bpm;
          const tempo = document.createElement('button');
          tempo.className = 'small';
          tempo.textContent = `♩ ${bpm} BPM`;
          tempo.title = `Set the metronome to ${bpm} BPM`;
          tempo.addEventListener('click', () => {
            this.onTempo(bpm);
            tempo.textContent = 'Metronome set ✓';
            setTimeout(() => (tempo.textContent = `♩ ${bpm} BPM`), 1500);
          });
          head.append(tempo);
        }

        const cells = document.createElement('div');
        cells.className = 'strum-grid';
        // Long patterns wrap after two bars' worth of cells.
        cells.style.setProperty('--cells', String(Math.min(grid.counts.length, 16)));
        grid.counts.forEach((count, i) => {
          const cell = document.createElement('button');
          cell.className = `strum-slot${/\d/.test(count) ? ' on-beat' : ''}`;
          const mark = document.createElement('span');
          mark.className = 'strum-mark';
          const arrow = document.createElement('span');
          arrow.className = 'strum-arrow';
          const name = document.createElement('span');
          name.className = 'strum-count';
          name.textContent = count;
          cell.append(mark, arrow, name);
          const paint = () => {
            const stroke = grid.strokes[i] as Stroke;
            const strokeMark = grid.marks[i] as StrokeMark;
            cell.dataset.state = stroke;
            // An unplayed cell shows a faint arrow for where the hand is heading anyway.
            arrow.textContent = STROKE_GLYPHS[stroke] || STROKE_GLYPHS[naturalStroke(i)];
            mark.textContent = MARK_GLYPHS[strokeMark];
            cell.setAttribute('aria-label', `${count || 'in between'}: ${STROKE_NAMES[stroke]}${MARK_NAMES[strokeMark]}`);
          };
          // Click to cycle: not played → strum → muted hit → not played.
          cell.addEventListener('click', () => {
            const stroke = grid.strokes[i] as Stroke;
            const next: Stroke = stroke === '-' ? naturalStroke(i) : stroke === 'x' ? '-' : 'x';
            grid.strokes = grid.strokes.slice(0, i) + next + grid.strokes.slice(i + 1);
            if (next === '-') grid.marks = grid.marks.slice(0, i) + '.' + grid.marks.slice(i + 1);
            this.save();
            paint();
            showHint();
          });
          paint();
          cells.append(cell);
        });

        card.append(head, cells);
        return card;
      }),
    );
    showHint();
  }

  private setScrolling(on: boolean) {
    this.scrolling = on;
    this.scrollCarry = 0;
    const button = this.el('scroll');
    button.setAttribute('aria-pressed', String(on));
    button.textContent = on ? '⏸ Auto-scroll' : '▶ Auto-scroll';
    if (on) this.startTicking();
  }

  private startTicking() {
    if (this.ticking) return;
    this.ticking = true;
    this.lastTick = performance.now();
    requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number) => {
    const dt = Math.min(0.1, (now - this.lastTick) / 1000);
    this.lastTick = now;

    if (this.scrolling) {
      // Move by whole pixels and carry the remainder, so slow speeds still move
      // and scrolling by hand isn't fought.
      this.scrollCarry += this.library.scrollSpeed * dt;
      const px = Math.floor(this.scrollCarry);
      this.scrollCarry -= px;
      this.sheet.scrollTop += px;
      if (this.sheet.scrollTop + this.sheet.clientHeight >= this.sheet.scrollHeight - 1) this.setScrolling(false);
    }
    if (!this.audio.paused) this.syncPlayer();

    if (this.scrolling || !this.audio.paused) requestAnimationFrame(this.tick);
    else this.ticking = false;
  };

  // ---------- Recording to play along with ----------

  private bindAudio() {
    const file = this.el<HTMLInputElement>('file');
    file.addEventListener('change', async () => {
      const song = this.current;
      const picked = file.files?.[0];
      file.value = '';
      if (!song || !picked) return;
      try {
        await saveAudio(song.id, picked);
      } catch {
        // Couldn't store it (private window, disk full): it still plays until reload.
      }
      song.audioName = picked.name;
      song.loop = null;
      this.save();
      this.playFrom(picked, song);
    });

    this.el('remove-audio').addEventListener('click', () => {
      const song = this.current;
      if (!song) return;
      song.audioName = null;
      song.loop = null;
      void deleteAudio(song.id).catch(() => {});
      this.save();
      this.clearAudio();
    });

    this.el('play').addEventListener('click', () => {
      if (this.audio.paused) void this.audio.play();
      else this.audio.pause();
    });

    const seek = this.el<HTMLInputElement>('seek');
    seek.addEventListener('input', () => {
      this.audio.currentTime = Number(seek.value);
      this.syncPlayer();
    });
    const rate = this.el<HTMLSelectElement>('rate');
    rate.addEventListener('change', () => (this.audio.playbackRate = Number(rate.value)));
    const volume = this.el<HTMLInputElement>('song-volume');
    volume.addEventListener('input', () => {
      this.audio.volume = this.library.volume = Number(volume.value);
      this.save();
    });

    this.el('loop-a').addEventListener('click', () => {
      this.loopStart = this.audio.currentTime;
      this.renderLoop();
    });
    this.el('loop-b').addEventListener('click', () => {
      const song = this.current;
      if (!song || this.loopStart === null || this.audio.currentTime < this.loopStart + 0.5) return;
      song.loop = [this.loopStart, this.audio.currentTime];
      this.loopStart = null;
      this.audio.currentTime = song.loop[0];
      this.save();
      this.renderLoop();
    });
    this.el('loop-clear').addEventListener('click', () => {
      const song = this.current;
      if (song) song.loop = null;
      this.loopStart = null;
      this.save();
      this.renderLoop();
    });

    this.audio.addEventListener('loadedmetadata', () => {
      seek.max = String(this.audio.duration);
      this.syncPlayer();
    });
    const playState = () => {
      const playing = !this.audio.paused;
      const button = this.el('play');
      button.textContent = playing ? '⏸' : '▶';
      button.setAttribute('aria-label', playing ? 'Pause the recording' : 'Play the recording');
      if (playing) this.startTicking();
    };
    this.audio.addEventListener('play', playState);
    this.audio.addEventListener('pause', playState);
    // Also fires in a background tab, where animation frames stop.
    this.audio.addEventListener('timeupdate', () => this.syncPlayer());
  }

  private async attachAudio(song: Song) {
    this.clearAudio();
    if (!song.audioName) return;
    const blob = await loadAudio(song.id).catch(() => null);
    if (this.current !== song || this.editing) return; // moved on while it loaded
    if (blob) {
      this.playFrom(blob, song);
    } else {
      // The stored file is gone (site data cleared), so offer to add it again.
      song.audioName = null;
      this.save();
    }
  }

  private playFrom(blob: Blob, song: Song) {
    this.clearAudio();
    this.audioUrl = URL.createObjectURL(blob);
    this.audio.src = this.audioUrl;
    this.audio.playbackRate = Number(this.el<HTMLSelectElement>('rate').value);
    void this.audio.setSinkId?.(this.outputId).catch(() => {});
    this.el('audio-name').textContent = song.audioName ?? '';
    this.el('no-audio').hidden = true;
    this.el('player').hidden = false;
    this.renderLoop();
  }

  private clearAudio() {
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    if (this.audioUrl) URL.revokeObjectURL(this.audioUrl);
    this.audioUrl = null;
    this.loopStart = null;
    this.el('no-audio').hidden = false;
    this.el('player').hidden = true;
    this.el<HTMLInputElement>('seek').value = '0';
    this.el('time').textContent = '0:00 / 0:00';
  }

  private stopPlayback() {
    this.audio.pause();
    if (this.scrolling) this.setScrolling(false);
    this.disarmDelete();
  }

  // Keeps the seek bar and clock current, and jumps back at the end of a loop.
  private syncPlayer() {
    const loop = this.current?.loop;
    if (loop && !this.audio.paused && this.audio.currentTime >= loop[1]) this.audio.currentTime = loop[0];
    const duration = Number.isFinite(this.audio.duration) ? this.audio.duration : 0;
    this.el<HTMLInputElement>('seek').value = String(this.audio.currentTime);
    this.el('time').textContent = `${formatTime(this.audio.currentTime)} / ${formatTime(duration)}`;
  }

  private renderLoop() {
    const loop = this.current?.loop ?? null;
    const waiting = this.loopStart !== null;
    this.el<HTMLButtonElement>('loop-b').disabled = !waiting;
    this.el('loop-clear').hidden = !loop && !waiting;
    const label = this.el('loop-label');
    if (waiting) label.textContent = `From ${formatTime(this.loopStart!)}. Click “to here” at the end of the part.`;
    else label.textContent = loop ? `Looping ${formatTime(loop[0])} – ${formatTime(loop[1])}` : '';
  }
}
