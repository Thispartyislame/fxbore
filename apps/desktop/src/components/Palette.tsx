import { useMemo, useState, type DragEvent } from 'react';
import { useReactFlow } from '@xyflow/react';
import type { BlockDef } from '@fxstudio/contracts';
import { blocks } from '../services.ts';
import { patchStore } from '../store/index.ts';
import { CATEGORY_INFO, filterPalette } from '../lib/palette.ts';
import { freeSpot } from '../lib/flow.ts';
import { BLOCK_MIME, GRID } from './Canvas.tsx';

export function Palette() {
  const [query, setQuery] = useState('');
  const groups = useMemo(() => filterPalette(blocks, query), [query]);
  const { screenToFlowPosition, getNodes } = useReactFlow();

  /**
   * Keyboard / click path: drop the block in the middle of the visible canvas, or to the right of it when a
   * block is already there, so blocks never land on top of each other (left to right, like the sound).
   */
  const addAtCentre = (def: BlockDef) => {
    const el = document.querySelector('.canvas-wrap');
    const r = el?.getBoundingClientRect();
    const p = r ? screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 }) : { x: 0, y: 0 };
    const snap = (v: number) => Math.round(v / GRID) * GRID;
    patchStore.getState().addNode(def.type, freeSpot(getNodes(), snap(p.x - 80), snap(p.y - 40), GRID));
  };

  const onDragStart = (e: DragEvent, def: BlockDef) => {
    e.dataTransfer.setData(BLOCK_MIME, def.type);
    e.dataTransfer.effectAllowed = 'copy';
  };

  return (
    <nav className="palette" aria-label="Blocks" data-tour="palette">
      <h2 className="panel-title">Blocks</h2>
      <p className="panel-hint">Drag a block onto the canvas, or press Enter to add it.</p>
      <input
        className="search"
        type="search"
        placeholder="Search blocks"
        aria-label="Search blocks"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="palette-groups">
        {groups.length === 0 && <p className="panel-hint">No blocks match “{query}”.</p>}
        {groups.map((g) => (
          <section key={g.category} className="palette-group" aria-label={CATEGORY_INFO[g.category].label}>
            <h3 title={CATEGORY_INFO[g.category].hint}>{CATEGORY_INFO[g.category].label}</h3>
            <ul>
              {g.blocks.map((b) => (
                <li key={b.type}>
                  <button
                    type="button"
                    className={`palette-item cat-${b.category}`}
                    draggable
                    onDragStart={(e) => onDragStart(e, b)}
                    onClick={() => addAtCentre(b)}
                    title={b.docs.oneLiner}
                    data-testid={`palette-${b.type}`}
                  >
                    <span className="palette-item-title">{b.title}</span>
                    <span className="palette-item-desc">{b.docs.oneLiner}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </nav>
  );
}
