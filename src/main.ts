import './styles.css';
import { byId } from './dom';
import { Engine, type Channel, type InputInfo } from './engine';
import { UNIT_IDS, unitSpec, unitsForPreset, type UnitId, type Units } from './rig';
import { PRESETS, type Preset } from './presets';
import { createKnob, type Knob } from './knob';
import { TunerPanel } from './tuner';
import { Metronome, MetronomePanel } from './metronome';
import { RecorderPanel } from './recorder';
import { SongsPanel } from './songs';

// Named for the app's original name, Riffbox; renaming it would lose saved settings.
const STORAGE_KEY = 'riffbox:v2';

interface State {
  preset: string;
  edited: boolean;
  units: Units;
  trim: number;
  channel: Channel;
  inputId: string;
  outputId: string;
}

const engine = new Engine();
const metronome = new Metronome();
const state = loadState();
const knobs = new Map<string, Knob>(); // keyed "unit.param"
const switches = new Map<UnitId, { button: HTMLButtonElement; card: HTMLElement }>();
let devices: { inputs: MediaDeviceInfo[]; outputs: MediaDeviceInfo[] } = { inputs: [], outputs: [] };
let inputInfo: InputInfo | null = null;
let live = false;
let userMuted = false;
let autoMuted = false;
let tunerMuted = false;

const inputSelect = byId<HTMLSelectElement>('inputSelect');
const outputSelect = byId<HTMLSelectElement>('outputSelect');
const channelSelect = byId<HTMLSelectElement>('channelSelect');
const powerBtn = byId<HTMLButtonElement>('powerBtn');
const muteBtn = byId<HTMLButtonElement>('muteBtn');
const switchChannelBtn = byId<HTMLButtonElement>('switchChannelBtn');
const meterFill = byId('meterFill');
const meterHint = byId('meterHint');
const clipLamp = byId('clipLamp');

// ---------- Saved settings ----------

// Function declarations, not consts: loadState() runs at the top of this module.
function isChannel(v: unknown): v is Channel {
  return v === '1' || v === '2' || v === 'both';
}

function readSaved(): Record<string, unknown> | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    return saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : null;
  } catch {
    return null; // Storage unavailable or corrupt: start fresh.
  }
}

// Saved data may be from an older version or hand-edited, so only take values
// that still fit the current shape.
function loadState(): State {
  const fresh: State = { preset: PRESETS[0].id, edited: false, units: unitsForPreset(PRESETS[0].units), trim: 0, channel: '1', inputId: '', outputId: '' };
  const saved = readSaved();
  if (!saved) return fresh;
  if (typeof saved.preset === 'string') fresh.preset = saved.preset;
  if (typeof saved.edited === 'boolean') fresh.edited = saved.edited;
  if (typeof saved.trim === 'number') fresh.trim = saved.trim;
  if (isChannel(saved.channel)) fresh.channel = saved.channel;
  if (typeof saved.inputId === 'string') fresh.inputId = saved.inputId;
  if (typeof saved.outputId === 'string') fresh.outputId = saved.outputId;
  // An untouched preset follows its current definition, so preset improvements reach you.
  const preset = PRESETS.find((p) => p.id === fresh.preset);
  if (preset && !fresh.edited) {
    fresh.units = unitsForPreset(preset.units);
    return fresh;
  }
  const units = (saved.units ?? {}) as Record<string, { on?: unknown; knobs?: Record<string, unknown> } | undefined>;
  for (const id of UNIT_IDS) {
    const target: { on: boolean; knobs: Record<string, number> } = fresh.units[id];
    const from = units[id];
    if (typeof from?.on === 'boolean') target.on = from.on;
    for (const key of Object.keys(target.knobs)) {
      const v = from?.knobs?.[key];
      if (typeof v === 'number') target.knobs[key] = v;
    }
  }
  return fresh;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Not fatal; settings just won't survive a reload.
    }
  }, 300);
}

function pushUnit<U extends UnitId>(id: U) {
  const settings = state.units[id];
  for (const k of unitSpec(id).knobs) engine.set(id, k.id, settings.knobs[k.id]);
  engine.setEnabled(id, settings.on);
}

function pushToEngine() {
  UNIT_IDS.forEach(pushUnit);
  engine.setTrim(state.trim);
  engine.setChannel(state.channel);
}

// ---------- Presets ----------

const presetButtons = new Map<string, HTMLButtonElement>();

function buildPresets() {
  const root = byId('presets');
  for (const preset of PRESETS) {
    const b = document.createElement('button');
    b.className = 'preset';
    b.innerHTML = `
      <span class="preset-emoji">${preset.emoji}</span>
      <span class="preset-name">${preset.name}</span>
      <span class="preset-desc">${preset.description}</span>
      <span class="preset-edited" hidden>Edited · click to reset</span>`;
    b.addEventListener('click', () => applyPreset(preset));
    presetButtons.set(preset.id, b);
    root.append(b);
  }
  renderPresets();
}

function renderPresets() {
  for (const [id, b] of presetButtons) {
    const active = id === state.preset;
    b.setAttribute('aria-pressed', String(active));
    b.querySelector<HTMLElement>('.preset-edited')!.hidden = !(active && state.edited);
  }
}

function syncUnitControls<U extends UnitId>(id: U) {
  const settings = state.units[id];
  for (const k of unitSpec(id).knobs) knobs.get(`${id}.${k.id}`)?.set(settings.knobs[k.id]);
  if (switches.has(id)) renderSwitch(id);
}

function applyPreset(preset: Preset) {
  state.preset = preset.id;
  state.edited = false;
  state.units = unitsForPreset(preset.units);
  UNIT_IDS.forEach(syncUnitControls);
  pushToEngine();
  renderPresets();
  save();
}

function markEdited() {
  if (!state.edited) {
    state.edited = true;
    renderPresets();
  }
  save();
}

// ---------- Pedalboard ----------

function buildUnit<U extends UnitId>(id: U): HTMLElement {
  const spec = unitSpec(id);
  const settings = state.units[id];
  const card = document.createElement('article');
  card.className = `unit ${spec.kind}`;
  if (spec.color) card.style.setProperty('--pedal', spec.color);
  card.innerHTML = `<header><h3>${spec.name}</h3><p>${spec.blurb}</p></header><div class="knobs"></div>`;

  const row = card.querySelector('.knobs')!;
  for (const k of spec.knobs) {
    const knob = createKnob({
      ...k,
      value: settings.knobs[k.id],
      onChange: (v) => {
        // Read through state, not `settings`: a preset change replaces the object.
        state.units[id].knobs[k.id] = v;
        engine.set(id, k.id, v);
        markEdited();
      },
    });
    knobs.set(`${id}.${k.id}`, knob);
    row.append(knob.el);
  }

  if (spec.kind === 'amp') {
    const grill = document.createElement('div');
    grill.className = 'grill';
    card.append(grill);
  } else {
    const button = document.createElement('button');
    button.className = 'footswitch';
    button.innerHTML = '<span class="led"></span><span class="sw-label"></span>';
    button.addEventListener('click', () => {
      const current = state.units[id];
      current.on = !current.on;
      engine.setEnabled(id, current.on);
      renderSwitch(id);
      markEdited();
    });
    if (id === 'gate') card.append(autoSetGateButton());
    card.append(button);
    switches.set(id, { button, card });
    renderSwitch(id);
  }
  return card;
}

// Listens while the strings are muted and sets the gate just above that hum.
function autoSetGateButton(): HTMLButtonElement {
  const b = document.createElement('button');
  b.className = 'small auto-set';
  b.textContent = 'Auto-set';
  b.title = 'Mute your strings with your hand, then click. Sets the threshold just above your guitar’s hum.';
  const finish = (text: string) => {
    b.textContent = text;
    setTimeout(() => {
      b.textContent = 'Auto-set';
      b.disabled = false;
    }, 2500);
  };
  b.addEventListener('click', async () => {
    if (!live) return setStatus('Plug in first, then use Auto-set.', 'error');
    b.disabled = true;
    b.textContent = 'Keep strings quiet…';
    const noiseDb = await engine.measurePeakDb(1500);
    if (noiseDb > -30) return finish('Too loud. Mute strings, retry');
    const threshold = Math.max(-80, Math.round(noiseDb + 6));
    state.units.gate.on = true;
    state.units.gate.knobs.threshold = threshold;
    knobs.get('gate.threshold')?.set(threshold);
    engine.set('gate', 'threshold', threshold);
    engine.setEnabled('gate', true);
    renderSwitch('gate');
    markEdited();
    finish(`Set to ${threshold} dB`);
  });
  return b;
}

function buildRig() {
  byId('rig').append(...UNIT_IDS.map(buildUnit));
}

function renderSwitch(id: UnitId) {
  const sw = switches.get(id);
  if (!sw) return;
  const on = state.units[id].on;
  sw.button.setAttribute('aria-pressed', String(on));
  sw.button.setAttribute('aria-label', `${unitSpec(id).name} ${on ? 'on' : 'off'}`);
  sw.button.querySelector('.sw-label')!.textContent = on ? 'On' : 'Off';
  sw.card.classList.toggle('off', !on);
}

function buildTrim() {
  const knob = createKnob({
    id: 'trim', label: 'Input boost', min: -12, max: 18, step: 1, def: 0, value: state.trim, unit: 'dB',
    hint: 'Extra digital boost. Use the Gain knob on your Scarlett first.',
    onChange: (v) => {
      state.trim = v;
      engine.setTrim(v);
      save();
    },
  });
  const note = document.createElement('p');
  note.className = 'muted small';
  note.textContent = 'Only needed if the Scarlett’s Gain knob is already turned all the way up and it still sounds quiet.';
  byId('trimSlot').append(knob.el, note);
}

// ---------- Devices ----------

const isFocusrite = (d: MediaDeviceInfo) => /scarlett|focusrite/i.test(d.label) && !['default', 'communications'].includes(d.deviceId);
const isLaptopMic = (label: string) => /macbook|built-in|internal|iphone/i.test(label);

async function openInput(deviceId: string) {
  let info: InputInfo;
  try {
    info = await engine.open(deviceId);
  } catch (err) {
    if (!deviceId || !(err instanceof DOMException) || !['OverconstrainedError', 'NotFoundError', 'NotReadableError'].includes(err.name)) throw err;
    state.inputId = '';
    info = await engine.open('');
  }
  inputInfo = info;
  // A Scarlett Solo's Input 1 is the mic socket; the guitar jack is Input 2.
  if (/solo/i.test(info.label) && info.channels >= 2 && state.channel === '1') {
    state.channel = '2';
    syncSelects();
    save();
  }
  pushToEngine();
  if (info.contextChanged) {
    // The rebuilt engine starts unmuted on the default output, without the metronome.
    applyMute();
    if (state.outputId) await chooseOutput(state.outputId);
    if (metronome.running) {
      metronome.stop();
      metronome.start();
    }
  }
  byId('channelField').hidden = info.channels < 2;
  // A laptop mic into laptop speakers squeals, so mute until a real input is picked.
  const laptop = isLaptopMic(info.label);
  if (laptop !== autoMuted) {
    autoMuted = laptop;
    userMuted = laptop;
    applyMute();
  }
  renderStatus();
}

async function refreshDevices() {
  const all = await navigator.mediaDevices.enumerateDevices();
  devices = {
    inputs: all.filter((d) => d.kind === 'audioinput'),
    outputs: all.filter((d) => d.kind === 'audiooutput'),
  };
  fillSelect(inputSelect, devices.inputs, 'Input');
  fillSelect(outputSelect, devices.outputs, 'Output');
  syncSelects();
}

function fillSelect(select: HTMLSelectElement, list: MediaDeviceInfo[], fallback: string) {
  select.replaceChildren(...list.map((d, i) => new Option(d.label || `${fallback} ${i + 1}`, d.deviceId)));
}

function syncSelects() {
  inputSelect.value = state.inputId || inputInfo?.deviceId || 'default';
  outputSelect.value = state.outputId || 'default';
  channelSelect.value = state.channel;
  renderSpeakerTip();
}

const isLaptopSpeakers = (label: string) => /macbook|built-in|internal/i.test(label);

function renderSpeakerTip() {
  const output = devices.outputs.find((d) => d.deviceId === (state.outputId || 'default'));
  byId('speakerTip').hidden = !live || !isLaptopSpeakers(output?.label ?? '');
}

async function pickFocusrite() {
  if (!state.inputId) {
    const scarlett = devices.inputs.find(isFocusrite);
    if (scarlett) {
      state.inputId = scarlett.deviceId;
      await openInput(scarlett.deviceId);
    }
  }
  if (!state.outputId && engine.canChooseOutput) {
    const scarlett = devices.outputs.find(isFocusrite);
    if (scarlett) state.outputId = scarlett.deviceId;
  }
  syncSelects();
}

async function chooseOutput(deviceId: string) {
  try {
    await engine.setOutput(deviceId);
    state.outputId = deviceId;
  } catch (err) {
    console.warn('Could not switch output', err);
    state.outputId = '';
  }
  songs.setOutput(state.outputId);
  syncSelects();
  save();
}

// ---------- Plug in / unplug ----------

async function plugIn() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus('Audio input needs a secure page. Open Soundbox at http://localhost (run start.command).', 'error');
    return;
  }
  powerBtn.disabled = true;
  setStatus('Connecting…');
  try {
    await openInput(state.inputId);
    await refreshDevices();
    await pickFocusrite();
    if (state.outputId) await chooseOutput(state.outputId);
    setLive(true);
    save();
  } catch (err) {
    console.error(err);
    engine.close();
    setStatus(explain(err), 'error');
  } finally {
    powerBtn.disabled = false;
  }
}

// The input dropped while we were live. Try to get it back for a few seconds
// before giving up, since USB hiccups usually recover on their own.
async function reconnect() {
  setStatus('Lost the Scarlett. Reconnecting…', 'error');
  for (let attempt = 0; attempt < 5 && live; attempt++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      await openInput(state.inputId);
      return;
    } catch {
      // Not back yet; try again.
    }
  }
  if (live) {
    unplug();
    setStatus('Lost the Scarlett. Check its USB cable and that no other app is using it, then click Plug in.', 'error');
  }
}

function unplug() {
  engine.close();
  setLive(false);
}

function explain(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError') return 'Microphone access was blocked. Click the icon at the left of the address bar, allow the microphone, then try again.';
  if (name === 'NotFoundError') return 'No audio input found. Is the Scarlett plugged in over USB?';
  if (name === 'NotReadableError') return 'The Scarlett is busy. Quit GarageBand or other audio apps, then try again.';
  return `Couldn't start audio: ${err instanceof Error ? err.message : String(err)}`;
}

function setLive(on: boolean) {
  live = on;
  powerBtn.textContent = on ? 'Unplug' : 'Plug in';
  powerBtn.classList.toggle('live', on);
  inputSelect.disabled = !on;
  outputSelect.disabled = !on || !engine.canChooseOutput;
  byId('outputNote').hidden = !on || engine.canChooseOutput;
  muteBtn.disabled = !on;
  renderSpeakerTip();
  tuner.setLive(on);
  recorder.setLive(on);
  if (!on) {
    hintKey = '';
    setHint(['off', 'Plug in to see your input level.']);
    meterFill.style.width = '0';
  }
  renderStatus();
}

function renderStatus() {
  if (!live || !inputInfo) return setStatus('Not plugged in');
  const latency = engine.latencyMs();
  setStatus(`● Live · ${inputInfo.label}${latency ? ` · ~${latency} ms` : ''}`, 'live');
}

function setStatus(text: string, tone: '' | 'live' | 'error' = '') {
  const el = byId('status');
  el.textContent = text;
  el.dataset.tone = tone;
}

function applyMute() {
  engine.setMuted(userMuted || tunerMuted);
  muteBtn.setAttribute('aria-pressed', String(userMuted));
  muteBtn.textContent = userMuted ? 'Muted' : 'Mute';
}

// ---------- Input level coaching ----------

type HintKey = 'off' | 'mic' | 'hot' | 'other' | 'idle' | 'silent' | 'quiet' | 'good';

const meterBuf = new Float32Array(1024);
let playLevel = 0;
let otherLevel = 0;
let lastPlayed = -Infinity;
let everPlayed = false;
let clipUntil = 0;
let hintKey: HintKey | '' = '';
// Peaks of recent half-second windows; the quietest one is the hum floor,
// so steady hum isn't mistaken for playing.
const windowPeaks: number[] = [];
let windowPeak = 0;
let windowStart = 0;
let humFloor = 0;

function meterLoop(now: number) {
  requestAnimationFrame(meterLoop);
  if (!live) return;

  const [p1, p2] = engine.channelPeaks(meterBuf);
  const selected = state.channel === '2' ? p2 : state.channel === 'both' ? Math.max(p1, p2) : p1;
  const other = state.channel === '1' ? p2 : state.channel === '2' ? p1 : 0;

  const db = 20 * Math.log10(selected + 1e-6);
  meterFill.style.width = `${Math.min(1, Math.max(0, (db + 60) / 60)) * 100}%`;
  if (selected > 0.95) clipUntil = now + 1500;
  clipLamp.classList.toggle('on', now < clipUntil);

  windowPeak = Math.max(windowPeak, selected);
  if (now - windowStart > 500) {
    windowPeaks.push(windowPeak);
    if (windowPeaks.length > 10) windowPeaks.shift();
    humFloor = Math.min(...windowPeaks);
    windowPeak = 0;
    windowStart = now;
  }

  if (selected > Math.min(0.03, Math.max(0.004, humFloor * 3))) {
    playLevel = Math.max(selected, playLevel * 0.995);
    lastPlayed = now;
    everPlayed = true;
  }
  if (now - lastPlayed > 3000) playLevel = 0;
  otherLevel = Math.max(other, otherLevel * 0.98);

  setHint(levelHint(now));
}

function levelHint(now: number): [HintKey, string] {
  if (inputInfo && isLaptopMic(inputInfo.label)) return ['mic', 'That’s your laptop’s microphone. Choose the Scarlett under “Guitar comes in from”.'];
  if (now < clipUntil || playLevel > 0.9) return ['hot', 'Too loud: turn the Gain knob on your Scarlett down until its ring stops flashing red.'];
  if (playLevel === 0) {
    if (otherLevel > 0.01) return ['other', 'Your guitar seems to be plugged into the other Scarlett input.'];
    return everPlayed ? ['idle', 'Ready when you are.'] : ['silent', 'No sound yet. Strum a few strings, and check the cable and the INST button.'];
  }
  if (playLevel < 0.04) return ['quiet', 'A bit quiet: turn the Gain knob on your Scarlett up.'];
  return ['good', 'Great level. Rock on!'];
}

function setHint([key, text]: [HintKey, string]) {
  if (key === hintKey) return;
  hintKey = key;
  meterHint.textContent = text;
  meterHint.dataset.level = key;
  switchChannelBtn.hidden = key !== 'other';
  switchChannelBtn.textContent = `Switch to Input ${state.channel === '1' ? 2 : 1}`;
}

// ---------- Wiring ----------

const tuner = new TunerPanel(engine, byId('tuner'), (muted) => {
  tunerMuted = muted;
  applyMute();
});
const metronomePanel = new MetronomePanel(metronome, byId('metronome'));
const recorder = new RecorderPanel(engine, metronome, byId('recorder'));
const songs = new SongsPanel(byId('songs'), (bpm) => metronomePanel.setBpm(bpm));

engine.onInputLost = () => void reconnect();
powerBtn.addEventListener('click', () => (live ? unplug() : plugIn()));
muteBtn.addEventListener('click', () => {
  userMuted = !userMuted;
  applyMute();
});
inputSelect.addEventListener('change', async () => {
  state.inputId = inputSelect.value;
  save();
  try {
    await openInput(state.inputId);
  } catch (err) {
    setStatus(explain(err), 'error');
  }
});
outputSelect.addEventListener('change', () => chooseOutput(outputSelect.value));
channelSelect.addEventListener('change', () => {
  if (!isChannel(channelSelect.value)) return;
  state.channel = channelSelect.value;
  engine.setChannel(state.channel);
  save();
});
switchChannelBtn.addEventListener('click', () => {
  state.channel = state.channel === '1' ? '2' : '1';
  engine.setChannel(state.channel);
  syncSelects();
  save();
});
navigator.mediaDevices?.addEventListener('devicechange', () => live && refreshDevices());

// Lets you poke at the live audio graph from the browser console while developing.
if (import.meta.env.DEV) Object.assign(window, { soundbox: { engine, state, songs } });

buildPresets();
buildRig();
buildTrim();
requestAnimationFrame(meterLoop);
