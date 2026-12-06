import { describe, expect, it } from 'vitest';
import type { IR, IRInstance, IRLine, IRPreset, Operand, ResourceRequest } from '@fxstudio/contracts';
import { compile } from './compile.ts';
import { toolchain } from './toolchain.ts';

const S = (sym: string): Operand => ({ sym });
const P = (phys: string): Operand => ({ phys });
const I = (imm: number): Operand => ({ imm });
const op = (o: string, ...args: Operand[]): IRLine => ({ op: o, args });
const reg = (sym: string, lifetime: ResourceRequest['lifetime'] = 'wire', pin?: string): ResourceRequest => {
  const r: ResourceRequest = { sym, cls: 'coreReg', lifetime };
  if (pin !== undefined) r.pin = pin;
  return r;
};
const inst = (
  nodeId: string,
  resources: ResourceRequest[],
  code: IRLine[],
  blockType = 'test.block',
): IRInstance => ({
  nodeId,
  blockType,
  resources,
  code,
});
const ir = (instances: IRInstance[], presets: IRPreset[] = []): IR => ({
  irVersion: 1,
  name: 'test',
  sampleRate: 48000,
  instances,
  presets,
});
const text = (r: ReturnType<typeof compile>) => r.asm.lines.map((l) => l.text).join('\n') + '\n';
const codes = (r: ReturnType<typeof compile>) => r.diagnostics.map((d) => d.code);
const errors = (r: ReturnType<typeof compile>) => r.diagnostics.filter((d) => d.severity === 'error');
const code = (r: ReturnType<typeof compile>) =>
  r.asm.lines.map((l) => l.text.replace(/;.*$/, '').trim()).filter((t) => t && !t.startsWith('.'));

function assembles(r: ReturnType<typeof compile>) {
  const a = toolchain.assemble(text(r));
  expect(a.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  return a.image!;
}

describe('compile()', () => {
  it('compiles an empty IR to a valid program and lists INSCLKs as unknown (ADR-014)', () => {
    const r = compile(ir([]));
    expect(errors(r)).toEqual([]);
    expect(r.report.used.instructions).toBe(0);
    expect(r.report.unknown).toEqual(['insclks']);
    expect(r.report.used.insclks).toBe(0);
    expect(Object.values(r.report.used).every(Number.isFinite)).toBe(true);
    expect(r.report.available).toMatchObject({
      instructions: 1024,
      coreRegs: 16,
      mregs: 128,
      delayWords: 32768,
    });
  });

  it('rejects an unknown IR version', () => {
    const r = compile({ ...ir([]), irVersion: 2 as 1 });
    expect(codes(r)).toEqual(['COMPILE_IR_VERSION']);
  });

  it('reuses wire registers once their last reader has run', () => {
    const n = 30;
    const instances: IRInstance[] = [inst('a', [reg('a::out')], [op('cpy_cs', S('a::out'), P('IN0'))])];
    for (let i = 0; i < n; i++) {
      const prev = i === 0 ? 'a::out' : `g${i - 1}::out`;
      instances.push(
        inst(
          `g${i}`,
          [reg(`g${i}::out`)],
          [op('multri', S(prev), I(0.5)), op('cpy_cc', S(`g${i}::out`), P('ACC32'))],
        ),
      );
    }
    instances.push(inst('z', [], [op('cpy_sc', P('OUT0'), S(`g${n - 1}::out`))]));
    const r = compile(ir(instances));
    expect(errors(r)).toEqual([]);
    expect(r.report.used.coreRegs).toBe(1);
    assembles(r);
  });

  it('never gives a value and its replacement the same register inside one instruction', () => {
    // b::out is written by the instruction that last reads a::out: they must not share.
    const r = compile(
      ir([
        inst('a', [reg('a::out')], [op('cpy_cs', S('a::out'), P('IN0'))]),
        inst('b', [reg('b::out')], [op('cpy_cc', S('b::out'), S('a::out'))]),
        inst('z', [], [op('cpy_sc', P('OUT0'), S('b::out'))]),
      ]),
    );
    expect(code(r)).toEqual(['cpy_cs r0, in0', 'cpy_cc r1, r0', 'cpy_sc out0, r1']);
  });

  it('keeps a value read before it is written (feedback) in its own register across samples', () => {
    const r = compile(
      ir([
        inst(
          'a',
          [reg('a::tmp', 'sample')],
          [op('cpy_cc', S('a::tmp'), S('b::out')), op('cpy_sc', P('OUT0'), S('a::tmp'))],
        ),
        inst(
          'b',
          [reg('b::out'), reg('b::t', 'sample')],
          [op('cpy_cs', S('b::t'), P('IN0')), op('cpy_cc', S('b::out'), S('b::t'))],
        ),
      ]),
    );
    expect(errors(r)).toEqual([]);
    const lines = code(r);
    // b::out must not share with a::tmp or b::t (it is live from the start to the end of the sample).
    expect(lines).toEqual(['cpy_cc r1, r0', 'cpy_sc out0, r1', 'cpy_cs r1, in0', 'cpy_cc r0, r1']);
  });

  it('does not allocate R15 when the program uses CHR (IS v1.2 p.37) and says so when registers run out', () => {
    const live = Array.from({ length: 16 }, (_, i) => `a::v${i}`);
    const reads = live.map((s) => op('cpy_sc', P('OUT0'), S(s)));
    const base = [
      inst(
        'a',
        live.map((s) => reg(s)),
        live.map((s) => op('cpy_cs', S(s), P('IN0'))),
      ),
      inst('z', [], reads),
    ];
    const ok = compile(ir(base));
    expect(errors(ok)).toEqual([]);
    expect(ok.report.used.coreRegs).toBe(16);
    const chr = compile(
      ir([
        ...base,
        inst(
          'c',
          [
            { sym: 'c::lfo', cls: 'sineLfo', lifetime: 'persistent' },
            { sym: 'c::line', cls: 'delay', size: 10, lifetime: 'persistent' },
          ],
          [op('wrdld', P('R15'), I(8)), op('chr', S('c::lfo'), S('c::line'))],
        ),
      ]),
    );
    expect(codes(chr)).toContain('RES_CORE_REGS_FULL');
    const d = chr.diagnostics.find((x) => x.code === 'RES_CORE_REGS_FULL')!;
    expect(d.message).toMatch(/scratch slots/);
    expect(d.detail).toMatch(/R15 is PARAM0 for CHR/);
  });

  it('renders LFO, ramp and delay sub-symbols per ADR-013', () => {
    const subIr = ir([
      inst(
        'm',
        [
          { sym: 'm::lfo', cls: 'sineLfo', lifetime: 'persistent' },
          { sym: 'm::ramp', cls: 'rampLfo', lifetime: 'persistent' },
          { sym: 'm::line', cls: 'delay', size: 600, lifetime: 'persistent' },
          { sym: 'm::p', cls: 'delay', size: 4097, lifetime: 'persistent' },
          reg('m::x', 'sample'),
        ],
        [
          op('cpy_cs', S('m::x'), S('m::lfo.S')),
          op('cpy_cs', S('m::x'), S('m::lfo.C')),
          op('cpy_sc', S('m::lfo.F'), S('m::x')),
          op('cpy_cs', S('m::x'), S('m::ramp.R')),
          op('cpy_sc', S('m::ramp.F'), S('m::x')),
          op('wrdld', P('R15'), I(500)),
          op('chr', S('m::lfo'), S('m::line')),
          op('chr', S('m::lfo.COS'), S('m::line')),
          op('pitch', S('m::ramp'), S('m::p')),
        ],
      ),
    ]);
    const r = compile(subIr);
    expect(errors(r)).toEqual([]);
    expect(code(r)).toEqual([
      'cpy_cs r0, lfo0_s',
      'cpy_cs r0, lfo0_c',
      'cpy_sc lfo0_f, r0',
      'cpy_cs r0, ramp0_r',
      'cpy_sc ramp0_f, r0',
      'wrdld r15, 500',
      'chr lfo0|sin, d_m_line',
      'chr lfo0|cos, d_m_line',
      'pitch rmp0, d_m_p',
    ]);
    expect(r.asm.lines.map((l) => l.text)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^\.mem d_m_line 599 /),
        expect.stringMatching(/^\.mem d_m_p 4096 /),
      ]),
    );
    const img = assembles(r);
    // Numeric addresses give the same words.
    const a = compile(subIr, { delayStyle: 'address' });
    expect(code(a)).toContain('chr lfo0|sin, 0');
    expect(code(a)).toContain('pitch rmp0, 600');
    expect(assembles(a).digest).toBe(img.digest);
  });

  it('honours LFO and register pins, and warns about pins it cannot use', () => {
    const r = compile(
      ir([
        inst(
          'm',
          [
            { sym: 'm::lfo', cls: 'sineLfo', lifetime: 'persistent', pin: 'LFO2' },
            reg('m::x', 'persistent', 'r7'),
            reg('m::y', 'persistent', 'acc32'),
          ],
          [op('cpy_cs', S('m::x'), S('m::lfo.S')), op('cpy_cc', S('m::y'), S('m::x'))],
        ),
      ]),
    );
    expect(code(r)).toEqual(['cpy_cs r7, lfo2_s', 'cpy_cc r0, r7']);
    expect(codes(r)).toEqual(['PIN_IGNORED']);
  });

  it('reports running out of sine LFOs and ramps with beginner wording', () => {
    const lfos = Array.from({ length: 5 }, (_, i) =>
      inst(
        `t${i}`,
        [{ sym: `t${i}::lfo`, cls: 'sineLfo', lifetime: 'persistent' }],
        [op('cpy_cs', P('ACC32'), S(`t${i}::lfo.S`))],
      ),
    );
    const r = compile(ir(lfos));
    const d = r.diagnostics.find((x) => x.code === 'RES_SINE_LFOS_FULL')!;
    expect(d.nodeId).toBe('t4');
    expect(d.message).toMatch(/wobble generators/);
    expect(r.report.used.sineLfos).toBe(4);
  });

  it('lays out delay memory in order and diagnoses overflow, naming the costly blocks', () => {
    const d = (id: string, size: number) =>
      inst(
        id,
        [{ sym: `${id}::line`, cls: 'delay', size, lifetime: 'persistent' }],
        [op('wrdel', S(`${id}::line`), P('ACC32'))],
      );
    const ok = compile(ir([d('a', 20000), d('b', 12768)]), { delayStyle: 'address' });
    expect(errors(ok)).toEqual([]);
    expect(code(ok)).toEqual(['wrdel 0, acc32', 'wrdel 20000, acc32']);
    expect(ok.report.used.delayWords).toBe(32768);
    expect(ok.report.byNode['b']).toMatchObject({ delayWords: 12768 });
    const over = compile(ir([d('a', 20000), d('b', 12769)]));
    const diag = over.diagnostics.find((x) => x.code === 'RES_DELAY_FULL')!;
    expect(diag.message).toMatch(/echo memory/);
    expect(diag.message).toMatch(/a\) uses 61%/);
    expect(diag.nodeId).toBe('a');
  });

  it('writes immediates in the operand format and refuses out-of-range or non-integer values', () => {
    const r = compile(
      ir([
        inst(
          'a',
          [reg('a::x', 'sample')],
          [
            op('cpy_cs', S('a::x'), P('IN0')),
            op('multri', S('a::x'), I(0.5)),
            op('multri', S('a::x'), I(-1)),
            op('addsi', P('ACC32'), I(1e-7)),
            op('sls', P('ACC32'), I(31)),
            op('wrdld', P('ACC32'), I(65535)),
            op('andi', P('ACC32'), I(0x4000)),
          ],
        ),
      ]),
    );
    expect(errors(r)).toEqual([]);
    expect(code(r).slice(1)).toEqual([
      'multri r0, 0.5',
      'multri r0, -1.0',
      'addsi acc32, 0.0000001',
      'sls acc32, 31',
      'wrdld acc32, 65535',
      'andi acc32, 16384',
    ]);
    assembles(r);
    const bad = compile(
      ir([
        inst(
          'n',
          [],
          [op('multri', P('ACC32'), I(1.5)), op('sls', P('ACC32'), I(1.5)), op('sls', P('ACC32'), I(32))],
        ),
      ]),
    );
    expect(codes(bad)).toEqual(['IMM_OUT_OF_RANGE', 'IMM_NOT_INTEGER', 'IMM_OUT_OF_RANGE']);
    expect(bad.diagnostics.every((d) => d.nodeId === 'n')).toBe(true);
  });

  it('turns presets into .creg/.mreg/.sreg lines and shares never-written constants', () => {
    const r = compile(
      ir(
        [
          inst(
            'a',
            [
              reg('a::z1', 'persistent'),
              reg('a::z2', 'persistent'),
              reg('a::s', 'persistent'),
              { sym: 'a::m', cls: 'mreg', lifetime: 'persistent' },
              { sym: 'a::lfo', cls: 'sineLfo', lifetime: 'persistent' },
            ],
            [
              op('adds', S('a::z1'), S('a::z2')),
              op('xor', P('ACC32'), S('a::s')),
              op('cpy_cc', S('a::s'), P('ACC32')),
              op('cpy_mc', S('a::m'), S('a::s')),
              op('cpy_cs', P('ACC32'), S('a::lfo.S')),
            ],
          ),
        ],
        [
          { sym: 'a::z1', value: 0, format: 'S.31' },
          { sym: 'a::z2', value: 0, format: 'S.31' },
          { sym: 'a::s', value: -1, format: 'S.31' },
          { sym: 'a::m', value: 0.25, format: 'S.31' },
          { sym: 'a::lfo.F', value: 0.0001, format: 'S.31' },
        ],
      ),
    );
    expect(errors(r)).toEqual([]);
    const t = text(r);
    expect(t).toContain('.creg r0 0.0\n');
    expect(t).toContain('.creg r1 -1.0\n');
    expect(t).toContain('.mreg mr0 0.25\n');
    expect(t).toContain('.sreg lfo0_f 0.0001\n');
    expect(code(r)[0]).toBe('adds r0, r0');
    const img = assembles(r);
    expect(img.presets).toEqual(
      expect.arrayContaining([
        { target: 'r1', raw: 0x80000001 }, // truncate(-1 * (2^31 - 1))
        { target: 'mr0', raw: 0x1fffffff },
      ]),
    );
  });

  it('diagnoses bad presets', () => {
    const res = [
      reg('a::s', 'persistent'),
      { sym: 'a::lfo', cls: 'sineLfo', lifetime: 'persistent' } as ResourceRequest,
    ];
    const body = [op('cpy_cc', S('a::s'), P('ACC32')), op('cpy_cs', P('ACC32'), S('a::lfo.S'))];
    const run = (presets: IRPreset[]) => codes(compile(ir([inst('a', res, body)], presets)));
    expect(
      run([
        { sym: 'a::s', value: 0.5, format: 'S.31' },
        { sym: 'a::s', value: 0.5, format: 'S.31' },
      ]),
    ).toEqual(['PRESET_DUPLICATE']);
    expect(
      run([
        { sym: 'a::s', value: 0.5, format: 'S.31' },
        { sym: 'a::s', value: 0.25, format: 'S.31' },
      ]),
    ).toEqual(['PRESET_DUPLICATE']);
    expect(run([{ sym: 'a::s', value: 1, format: 'S.31' }])).toEqual(['PRESET_RANGE']);
    // 'Q9.7' is deliberately invalid: compile() must still reject unknown formats at runtime (IR may come from files).
    expect(run([{ sym: 'a::s', value: 1, format: 'Q9.7' as 'int' }])).toEqual(['PRESET_FORMAT']);
    expect(run([{ sym: 'a::lfo.S', value: 0.1, format: 'S.31' }])).toEqual(['PRESET_TARGET']);
    expect(run([{ sym: 'nobody::x', value: 0.1, format: 'S.31' }])).toEqual(['COMPILE_UNKNOWN_SYMBOL']);
  });

  it('reports IR bugs on the block that caused them', () => {
    const r = compile(
      ir([
        inst(
          'a',
          [{ sym: 'a::line', cls: 'delay', size: 4, lifetime: 'persistent' }],
          [
            op('cpy_cc', S('a::line'), P('ACC32')),
            op('cpy_cc', S('a::nope'), P('ACC32')),
            op('frob', P('ACC32')),
            op('adds', P('ACC32')),
          ],
        ),
      ]),
    );
    expect(codes(r)).toEqual([
      'COMPILE_OPERAND_CLASS',
      'COMPILE_UNKNOWN_SYMBOL',
      'COMPILE_UNKNOWN_OP',
      'COMPILE_OPERAND_COUNT',
    ]);
    expect(r.diagnostics.every((d) => d.nodeId === 'a' && /bug in the app/.test(d.message))).toBe(true);
  });

  it('spills persistent values to MREGs with CPY_CM / CPY_MC when core registers run out', () => {
    const n = 20;
    const instances: IRInstance[] = [inst('in', [reg('in::x')], [op('cpy_cs', S('in::x'), P('IN0'))])];
    for (let i = 0; i < n; i++) {
      const prev = i === 0 ? 'in::x' : `f${i - 1}::out`;
      instances.push(
        inst(
          `f${i}`,
          [reg(`f${i}::out`), reg(`f${i}::y`, 'persistent')],
          [
            op('subs', S(prev), S(`f${i}::y`)),
            op('multri', P('ACC32'), I(0.25)),
            op('adds', P('ACC32'), S(`f${i}::y`)),
            op('cpy_cc', S(`f${i}::y`), P('ACC32')),
            op('cpy_cc', S(`f${i}::out`), P('ACC32')),
          ],
        ),
      );
    }
    instances.push(inst('out', [], [op('cpy_sc', P('OUT0'), S(`f${n - 1}::out`))]));
    const r = compile(ir(instances));
    expect(errors(r)).toEqual([]);
    expect(codes(r)).toEqual(['RES_CORE_REGS_SPILLED']);
    // 16 registers: 1 wire + 1 temporary + 14 states, so 6 states live in MREGs.
    expect(r.report.used.mregs).toBe(6);
    const f0 = r.asm.lines.filter((l) => l.origin?.nodeId === 'f0').map((l) => l.text.replace(/ ;.*$/, ''));
    expect(f0.filter((t) => !t.startsWith(';') && t)).toEqual([
      'cpy_cm r15, mr0',
      'subs r14, r15',
      'multri acc32, 0.25',
      'adds acc32, r15',
      'cpy_cc r15, acc32',
      'cpy_mc mr0, r15',
      'cpy_cc r14, acc32',
    ]);
    assembles(r);
  });

  it('marks every generated instruction with its block and counts them per node', () => {
    const r = compile(
      ir([
        inst('a', [reg('a::out')], [{ comment: 'read' }, op('cpy_cs', S('a::out'), P('IN0'))], 'io.input'),
        inst(
          'b',
          [],
          [op('cpy_sc', P('OUT0'), S('a::out')), op('cpy_sc', P('OUT1'), S('a::out'))],
          'io.output',
        ),
      ]),
    );
    const instr = r.asm.lines.filter((l) => /^[a-z]/.test(l.text));
    expect(instr.every((l) => l.origin !== undefined)).toBe(true);
    expect(instr.map((l) => l.origin!.nodeId)).toEqual(['a', 'b', 'b']);
    expect(r.report.byNode).toEqual({ a: { instructions: 1, coreRegs: 1 }, b: { instructions: 2 } });
    expect(r.asm.lines.some((l) => l.text === '; ---- io.input (a) ----')).toBe(true);
    expect(r.report.unknown).toEqual(['insclks']);
    for (const rec of Object.values(r.report.byNode))
      expect(Object.values(rec).every((n) => Number.isFinite(n))).toBe(true);
  });

  it('heads each block with its title and keeps the node id visible (ADR-014)', () => {
    const gain = () => inst('gain-1', [reg('g::t')], [op('cpy_cs', S('g::t'), P('IN0'))], 'util.gain');
    const titled = { ...gain(), title: 'Gain' };
    const evil = {
      ...inst('x', [], [op('cpy_sc', P('OUT0'), P('ACC32'))], 'io.output'),
      title: 'Out\ncpy_sc out1, acc32',
    };
    const r = compile(ir([titled, evil]));
    expect(errors(r)).toEqual([]);
    const text = r.asm.lines.map((l) => l.text);
    expect(text).toContain('; ---- Gain (gain-1) ----');
    // A title is user text: it must stay inside one comment line.
    expect(text).toContain('; ---- Out cpy_sc out1, acc32 (x) ----');
    expect(text.filter((t) => /^cpy_sc/i.test(t))).toHaveLength(1);
    const noTitle = compile(ir([gain()]));
    expect(noTitle.asm.lines.map((l) => l.text)).toContain('; ---- util.gain (gain-1) ----');
  });

  it('substitutes {{local}} placeholders in Raw ASM lines', () => {
    const r = compile(
      ir([
        inst(
          'raw',
          [reg('raw::t', 'sample'), { sym: 'raw::lfo', cls: 'sineLfo', lifetime: 'persistent' }],
          [{ raw: 'cpy_cs {{t}}, {{lfo.S}}' }, { raw: 'cpy_sc out0, {{ t }}' }],
        ),
      ]),
    );
    expect(errors(r)).toEqual([]);
    expect(code(r)).toEqual(['cpy_cs r0, lfo0_s', 'cpy_sc out0, r0']);
    assembles(r);
  });

  it('is deterministic, including for IR with a different object key order', () => {
    const base = ir([
      inst(
        'a',
        [reg('a::out'), { sym: 'a::line', cls: 'delay', size: 100, lifetime: 'persistent' }],
        [op('cpy_cs', S('a::out'), P('IN0')), op('wrdel', S('a::line'), S('a::out'))],
      ),
    ]);
    const shuffled = reverseKeys(base) as IR;
    expect(JSON.stringify(Object.keys(shuffled))).not.toBe(JSON.stringify(Object.keys(base)));
    const a = compile(base);
    const b = compile(shuffled);
    expect(text(b)).toBe(text(a));
    expect(assembles(b).digest).toBe(assembles(a).digest);
  });
});

/** Deep copy with every object's keys in reverse order. */
export function reverseKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(reverseKeys);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v)
        .reverse()
        .map((k) => [k, reverseKeys((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}
