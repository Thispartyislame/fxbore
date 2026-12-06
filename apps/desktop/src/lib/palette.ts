import type { BlockDef, BlockType } from '@fxstudio/contracts';

export type Category = BlockDef['category'];

/** Beginner-first category names, in palette order. */
export const CATEGORY_INFO: Record<Category, { label: string; hint: string }> = {
  io: { label: 'In & out', hint: 'Where sound enters and leaves, plus volume.' },
  filter: { label: 'Tone (filters)', hint: 'Make the sound brighter or darker.' },
  dynamics: { label: 'Drive & dynamics', hint: 'Distortion, compression, gates.' },
  time: { label: 'Echo & space', hint: 'Delays and reverbs.' },
  modulation: { label: 'Wobble (modulation)', hint: 'Chorus, tremolo, phaser...' },
  pitch: { label: 'Pitch', hint: 'Octaves and pitch shifting.' },
  control: { label: 'Knobs & switches', hint: 'Things you touch, and things that move by themselves.' },
  output: { label: 'Lights', hint: 'LEDs on the pedal.' },
  expert: { label: 'Expert', hint: 'Hand-written code.' },
};

export const CATEGORY_ORDER = Object.keys(CATEGORY_INFO) as Category[];

export interface PaletteGroup {
  category: Category;
  blocks: BlockDef[];
}

/** Case-insensitive search over title, one-liner, type and category label. Empty groups are dropped. */
export function filterPalette(defs: ReadonlyMap<BlockType, BlockDef>, query: string): PaletteGroup[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (b: BlockDef) => {
    const hay = `${b.title} ${b.docs.oneLiner} ${b.type} ${CATEGORY_INFO[b.category].label}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  };
  return CATEGORY_ORDER.map((category) => ({
    category,
    blocks: [...defs.values()]
      .filter((b) => b.category === category && matches(b))
      .sort((a, b) => a.title.localeCompare(b.title, 'en')),
  })).filter((g) => g.blocks.length > 0);
}
