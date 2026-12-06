import { describe, expect, it } from 'vitest';
import type { ParamDef } from '@fxstudio/contracts';
import { FAKE_BLOCKS, gainBlock, lowpassBlock } from '../fakes/blocks.ts';
import { fakeCompile, topoOrder } from '../fakes/compile.ts';
import { FAKE_LIMITS } from '../fakes/chip.ts';
import { createPatchStore } from '../store/patchStore.ts';
import { fakeValidateEdge } from '../fakes/validate.ts';
import { formatValue, fromSlider, toSlider, unitLabel } from './format.ts';
import { filterPalette } from './palette.ts';
import {
  meterFill,
  meterLevel,
  percentText,
  RESOURCE_INFO,
  RESOURCE_ORDER,
  topConsumers,
} from './resources.ts';
import { linesForNodes, nodeForLine } from './code.ts';
import { getLearnMode, LEARN_MODE_KEY, setLearnMode } from './learnMode.ts';
import { historyActionFor } from './useUndoShortcuts.ts';
import { inHandle, outHandle, portFromHandle, toFlowEdges, toFlowNodes } from './flow.ts';

function wiredGraph() {
  const store = createPatchStore({
    defs: FAKE_BLOCKS,
    validate: (g, f, t) => fakeValidateEdge(g, f, t, FAKE_BLOCKS),
  });
  const s = store.getState;
  const i = s().addNode('io.input', { x: 0, y: 0 });
  const g = s().addNode('io.gain', { x: 200, y: 0 });
  const o = s().addNode('io.output', { x: 400, y: 0 });
  s().connect({ node: i, port: 'l' }, { node: g, port: 'in' });
  s().connect({ node: g, port: 'out' }, { node: o, port: 'l' });
  return s().graph;
}

describe('format', () => {
  it('formats engineering units', () => {
    expect(formatValue(2000, 'Hz')).toBe('2.00 kHz');
    expect(formatValue(440, 'Hz')).toBe('440 Hz');
    expect(formatValue(-6, 'dB')).toBe('-6.0 dB');
    expect(formatValue(3, 'dB')).toBe('+3.0 dB');
    expect(formatValue(1500, 'ms')).toBe('1.50 s');
    expect(unitLabel('none')).toBe('');
  });
  it('log taper round-trips through the slider', () => {
    const p = lowpassBlock.params[0] as ParamDef;
    expect(toSlider(p, 100)).toBe(0);
    expect(toSlider(p, 12000)).toBeCloseTo(1);
    expect(fromSlider(p, toSlider(p, 2000))).toBe(2000);
  });
  it('linear slider snaps to step', () => {
    const p = gainBlock.params[0] as ParamDef;
    expect(fromSlider(p, 0.5)).toBe(-18);
    expect(fromSlider(p, 2)).toBe(24);
  });
});

describe('palette', () => {
  it('groups by category in order and searches docs', () => {
    expect(filterPalette(FAKE_BLOCKS, '').map((g) => g.category)).toEqual(['io', 'filter', 'control']);
    const darker = filterPalette(FAKE_BLOCKS, 'darker');
    expect(darker.flatMap((g) => g.blocks.map((b) => b.type))).toEqual(['filter.lowpass']);
    expect(filterPalette(FAKE_BLOCKS, 'zzz')).toEqual([]);
  });
});

describe('resources', () => {
  it('classifies levels and fills', () => {
    expect(meterLevel(10, 100)).toBe('ok');
    expect(meterLevel(80, 100)).toBe('warn');
    expect(meterLevel(101, 100)).toBe('over');
    expect(meterFill(200, 100)).toBe(1);
    expect(meterFill(0, 0)).toBe(0);
    expect(percentText(7, 3500)).toBe('<1%');
    expect(percentText(0, 3500)).toBe('0%');
    expect(percentText(350, 3500)).toBe('10%');
  });
  it('puts the execution-time budget first with the agreed beginner wording', () => {
    expect(RESOURCE_ORDER[0]).toBe('insclks');
    expect(RESOURCE_INFO.insclks.label).toBe('Time per sample');
  });
  it('lists the top consumers', () => {
    const { report } = fakeCompile(wiredGraph(), FAKE_BLOCKS);
    expect(topConsumers(report, 'instructions')[0]).toEqual({ nodeId: 'gain-1', amount: 3 });
  });
});

describe('fake compile', () => {
  it('orders topologically and tags origins', () => {
    const g = wiredGraph();
    expect(topoOrder(g)).toEqual(['input-1', 'gain-1', 'output-1']);
    const { asm, report } = fakeCompile(g, FAKE_BLOCKS);
    const gainLines = linesForNodes(asm, ['gain-1']);
    expect(gainLines.length).toBeGreaterThan(0);
    expect(nodeForLine(asm, gainLines[0]!)).toBe('gain-1');
    expect(nodeForLine(asm, 0)).toBeUndefined();
    expect(report.used.insclks).toBe(report.used.instructions);
    expect(report.available.insclks).toBe(FAKE_LIMITS.insclksPerSample(48000).value);
    expect(linesForNodes(asm, [])).toEqual([]);
  });
  it('is deterministic', () => {
    const a = fakeCompile(wiredGraph(), FAKE_BLOCKS);
    const b = fakeCompile(wiredGraph(), FAKE_BLOCKS);
    expect(a.asm).toEqual(b.asm);
  });
});

describe('flow mapping', () => {
  it('maps handles and graph to React Flow shapes', () => {
    expect(portFromHandle(inHandle('l'))).toBe('l');
    expect(portFromHandle(outHandle('out'))).toBe('out');
    expect(portFromHandle(null)).toBeNull();
    const g = wiredGraph();
    const nodes = toFlowNodes(g, FAKE_BLOCKS, { nodes: ['gain-1'], edges: [] });
    expect(nodes.find((n) => n.id === 'gain-1')?.selected).toBe(true);
    const edges = toFlowEdges(g, FAKE_BLOCKS, { nodes: [], edges: [] });
    expect(edges[0]).toMatchObject({ source: 'input-1', sourceHandle: 'out:l', targetHandle: 'in:in' });
    expect(edges[0]!.className).toContain('wire-audio');
  });
});

describe('learn mode + shortcuts', () => {
  it('stores the first-launch answer', () => {
    const m = new Map<string, string>();
    const st = {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
    };
    expect(getLearnMode(st)).toBeNull();
    setLearnMode('beginner', st);
    expect(m.get(LEARN_MODE_KEY)).toBe('beginner');
    expect(getLearnMode(st)).toBe('beginner');
  });
  it('maps undo/redo keys', () => {
    const k = (key: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey', boolean>> = {}) =>
      historyActionFor({ key, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });
    expect(k('z', { ctrlKey: true })).toBe('undo');
    expect(k('Z', { metaKey: true, shiftKey: true })).toBe('redo');
    expect(k('y', { ctrlKey: true })).toBe('redo');
    expect(k('z')).toBeNull();
  });
});
