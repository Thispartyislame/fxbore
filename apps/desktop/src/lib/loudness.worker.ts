/** Measures A/B loudness off the main thread: each job renders a few seconds on the emulator. */
import type { ControlState, ProgramImage } from '@fxstudio/contracts';
import { measureLoudness, sourceSamples, type Loudness } from './loudness.ts';

export interface LoudnessJob {
  id: number;
  images: ProgramImage[];
  sourceKey: string;
  controls: ControlState;
  sampleRate: number;
}

export type LoudnessReply =
  { id: number; ok: true; results: Loudness[] } | { id: number; ok: false; error: string };

const inputs = new Map<string, Float32Array>();

self.onmessage = (e: MessageEvent<LoudnessJob>) => {
  const { id, images, sourceKey, controls, sampleRate } = e.data;
  try {
    const k = `${sourceKey}@${sampleRate}`;
    let input = inputs.get(k);
    if (!input) {
      input = sourceSamples(sourceKey, sampleRate);
      inputs.set(k, input);
    }
    const results = images.map((img) => measureLoudness(img, input, controls, sampleRate));
    (self as unknown as Worker).postMessage({ id, ok: true, results } satisfies LoudnessReply);
  } catch (err) {
    (self as unknown as Worker).postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies LoudnessReply);
  }
};
