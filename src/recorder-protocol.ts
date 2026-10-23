// Messages between the recorder tap on the audio thread and the page.
export type RecorderCommand = 'start' | 'stop';
export type RecorderMessage = 'done' | Float32Array[];
