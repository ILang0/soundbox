// AudioContext.setSinkId (Chrome/Edge 110+) isn't in TypeScript's DOM types yet.
// Optional, because Safari and Firefox don't have it.
interface AudioContext {
  setSinkId?(sinkId: string): Promise<void>;
}
