import type { BlockDef, BlockType } from '@fxstudio/contracts';
import { controlLfo } from './control-lfo/index.ts';
import { controlPot } from './control-pot/index.ts';
import { controlSwitch } from './control-switch/index.ts';
import { controlTap } from './control-tap/index.ts';
import { dynDrive } from './dyn-drive/index.ts';
import { dynEnvelope } from './dyn-envelope/index.ts';
import { filterDcblock } from './filter-dcblock/index.ts';
import { filterOnepole } from './filter-onepole/index.ts';
import { filterSvf } from './filter-svf/index.ts';
import { ioInput } from './io-input/index.ts';
import { ioOutput } from './io-output/index.ts';
import { modChorus } from './mod-chorus/index.ts';
import { modFlanger } from './mod-flanger/index.ts';
import { modPhaser } from './mod-phaser/index.ts';
import { modTremolo } from './mod-tremolo/index.ts';
import { modVibrato } from './mod-vibrato/index.ts';
import { timeDelay } from './time-delay/index.ts';
import { utilGain } from './util-gain/index.ts';
import { utilMixer } from './util-mixer/index.ts';

export {
  controlLfo,
  controlPot,
  controlSwitch,
  controlTap,
  dynDrive,
  dynEnvelope,
  filterDcblock,
  filterOnepole,
  filterSvf,
  ioInput,
  ioOutput,
  modChorus,
  modFlanger,
  modPhaser,
  modTremolo,
  modVibrato,
  timeDelay,
  utilGain,
  utilMixer,
};
export * from './shared/fx.ts';

const ALL: readonly BlockDef[] = [
  ioInput,
  ioOutput,
  utilGain,
  utilMixer,
  controlPot,
  controlSwitch,
  controlLfo,
  controlTap,
  filterOnepole,
  timeDelay,
  modTremolo,
  modChorus,
  dynDrive,
  filterDcblock,
  filterSvf,
  modVibrato,
  modFlanger,
  modPhaser,
  dynEnvelope,
];

/** The block library, keyed by type. Iteration order is sorted by type for determinism. */
export const BLOCKS: ReadonlyMap<BlockType, BlockDef> = new Map(
  [...ALL].sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0)).map((d) => [d.type, d] as const),
);
