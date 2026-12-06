/** Browser side of the loudness worker: one worker, created on first use, one reply per job. */
import type { ControlState, ProgramImage } from '@fxstudio/contracts';
import type { Loudness } from './loudness.ts';
import type { LoudnessJob, LoudnessReply } from './loudness.worker.ts';

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (r: Loudness[]) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./loudness.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<LoudnessReply>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.results);
      else p.reject(new Error(e.data.error));
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(e.message || 'the measuring worker failed'));
      pending.clear();
      worker = null;
    };
  }
  return worker;
}

/** Loudness of each program playing `sourceKey` with `controls`, measured on the emulator in a worker. */
export function measureInWorker(
  images: ProgramImage[],
  sourceKey: string,
  controls: ControlState,
  sampleRate: number,
): Promise<Loudness[]> {
  const id = nextId++;
  const job: LoudnessJob = { id, images, sourceKey, controls, sampleRate };
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage(job);
  });
}
