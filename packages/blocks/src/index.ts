import type { BlockDef, BlockType } from '@fxstudio/contracts';
import { controlPot } from './control-pot/index.ts';
import { ioInput } from './io-input/index.ts';
import { ioOutput } from './io-output/index.ts';
import { utilGain } from './util-gain/index.ts';

export { controlPot, ioInput, ioOutput, utilGain };

const ALL: readonly BlockDef[] = [ioInput, ioOutput, utilGain, controlPot];

/** The block library, keyed by type. Iteration order is sorted by type for determinism. */
export const BLOCKS: ReadonlyMap<BlockType, BlockDef> = new Map(
  [...ALL].sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0)).map((d) => [d.type, d] as const),
);
