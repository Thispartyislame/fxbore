import { describe, expect, it } from 'vitest';
import { toolchain } from '@fxstudio/fxcore-core';
import { assembleText, blocks, compilePatch, exportFiles, imageFromHex } from './services.ts';
import { buildDemoPatch, demoParams } from './lib/hearIt.ts';

/** Every block's demo patch: a real program for each block in the library (13 programs today). */
const programs = [...blocks.values()].flatMap((def) => {
  const d = buildDemoPatch(def, demoParams(def, 'demo'));
  return d.ok ? [{ name: def.type, r: compilePatch(d.graph) }] : [];
});

describe('Export .fxc / .hex', () => {
  it('has programs to check', () => expect(programs.length).toBeGreaterThanOrEqual(10));

  for (const { name, r } of programs) {
    it(`${name}: .hex is the pipeline's image; .fxc reassembles to the same digest`, () => {
      const files = exportFiles(r)!;
      expect(files).not.toBeNull();
      // .hex is exactly toolchain.toHex(image) and reads back to the same program.
      expect(files.hex).toBe(toolchain.toHex(r.image!));
      expect(imageFromHex(files.hex).digest).toBe(r.image!.digest);
      // .fxc is the code pane's text, and assembling it again gives the very same program.
      expect(files.fxc).toBe(r.asm.lines.map((l) => l.text).join('\n') + '\n');
      expect(assembleText(files.fxc, 'x')!.digest).toBe(r.image!.digest);
    });
  }

  it('refuses to export a patch that cannot be built', () => {
    const tremolo = blocks.get('mod.tremolo')!;
    const d = buildDemoPatch(tremolo, demoParams(tremolo, 'demo'));
    if (!d.ok) throw new Error(d.reason);
    const one = d.graph.nodes.find((n) => n.type === 'mod.tremolo')!;
    // Five tremolos need five LFOs; the chip has four.
    const extra = [1, 2, 3, 4].map((k) => ({ ...one, id: `t${k}` }));
    const r = compilePatch({ ...d.graph, nodes: [...d.graph.nodes, ...extra] });
    expect(r.image).toBeNull();
    expect(exportFiles(r)).toBeNull();
  });
});
