# Soundbox

A simple guitar studio for your Focusrite Scarlett, in the browser. It has amp and pedal presets, a pedalboard you can tweak, a tuner, a metronome and a recorder.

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
- `src/tuner.ts`, `src/metronome.ts`, `src/recorder.ts`: the tools
- `src/knob.ts`, `src/dom.ts`: the knob control and element-lookup helpers
