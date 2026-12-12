# Soundbox

A simple guitar studio for your Focusrite Scarlett, in the browser. It has amp and pedal presets, a pedalboard you can tweak, a song book for playing along, a tuner, a metronome and a recorder.

Built with TypeScript and Vite. There are no runtime dependencies: all sound comes from the browser's Web Audio API.

## Run it

Double-click `start.command`. If macOS blocks it, right-click it and choose Open. The first run installs the build tools; after that it opens Soundbox in Chrome. Close the Terminal window to stop it.

Or from a terminal in this folder:

```bash
npm install
npm run dev
```

Then open http://localhost:5178 in **Chrome**. Safari works too, but it can't choose the output device.

## First-time setup

1. Plug the guitar into the Scarlett's instrument input (**Input 2** on a Solo, **Input 1** on a 2i2) and press **INST**.
2. Plug headphones into the Scarlett. Turn **Direct Monitor off**.
3. Click **Plug in** and allow microphone access.
4. Play, and turn the Scarlett's Gain knob until the meter says "Great level".

Quit GarageBand first. Two apps fighting over the Scarlett can make it unavailable.

## Playing along with songs

Under **Play a song**, type a song name and click **Find chords**. That opens the search results on a chord site in a new tab. Copy the chords and lyrics, come back, paste them in and save. The song stays in your list.

Soundbox can't fetch chord sheets itself: they're copyrighted, and the chord sites don't offer a way for other apps to read them.

Each song shows its chords above the lyrics, a fingering diagram for every chord, and controls to change key, auto-scroll and resize the text. If the pasted sheet includes strumming patterns, each one becomes a beat grid with its arrows and accents, and a tempo button sets the metronome. The arrows are read from the page markup that a copy from Ultimate Guitar carries along; if they don't come through, click the counts to mark them yourself. You can also attach an audio file you have of the song, then slow it down or loop a section. Songs are saved in your browser, on this computer only.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server on port 5178, reloads on save |
| `npm run typecheck` | Type-checks the app and the audio-thread code |
| `npm run build` | Type-checks, then builds a static site into `dist/` |
| `npm run preview` | Serves the `dist/` build on port 5178 |

## Files

- `src/engine.ts`: the signal chain (gate → overdrive → amp + cabinet → chorus → delay → reverb → limiter)
- `src/worklets.ts`: noise gate and recorder, running on the audio thread. They have their own `tsconfig.worklet.json` because that thread has no DOM.
- `src/rig.ts`: pedal and knob definitions. Unit and knob ids are turned into types, so a misspelled knob in code or a preset fails to compile.
- `src/presets.ts`: the six starting sounds
- `src/main.ts`: page wiring, device picking and input-level coaching
- `src/chords.ts`: reads pasted chord sheets, transposes chords and works out fingering diagrams
- `src/songs.ts`: the song book, sheet view, auto-scroll and play-along player
- `src/strum-import.ts`: reads strumming arrows from the HTML of a paste from Ultimate Guitar. It depends on their current class names, with a fallback for when those change
- `src/audio-store.ts`: keeps each song's audio file in the browser's IndexedDB
- `src/tuner.ts`, `src/metronome.ts`, `src/recorder.ts`: the tools
- `src/knob.ts`, `src/dom.ts`: the knob control and element-lookup helpers
