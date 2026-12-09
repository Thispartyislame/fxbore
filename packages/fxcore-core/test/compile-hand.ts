/** Hand-written IR for forms the block library does not produce yet (checked against the official assembler). */
import type { IR, IRInstance, IRLine, IRPreset, Operand } from '@fxstudio/contracts';

const S = (sym: string): Operand => ({ sym });
const P = (phys: string): Operand => ({ phys });
const I = (imm: number): Operand => ({ imm });
const op = (o: string, ...args: Operand[]): IRLine => ({ op: o, args });
const hand = (name: string, instances: IRInstance[], presets: IRPreset[] = []): { name: string; ir: IR } => ({
  name,
  ir: { irVersion: 1, name, sampleRate: 48000, instances, presets },
});

export function handCases(): Array<{ name: string; ir: IR }> {
  const spill: IRInstance[] = [
    {
      nodeId: 'in',
      blockType: 'io.input',
      resources: [{ sym: 'in::x', cls: 'coreReg', lifetime: 'wire' }],
      code: [op('cpy_cs', S('in::x'), P('IN0'))],
    },
  ];
  for (let i = 0; i < 20; i++) {
    const prev = i === 0 ? 'in::x' : `f${i - 1}::out`;
    spill.push({
      nodeId: `f${i}`,
      blockType: 'test.onepole',
      resources: [
        { sym: `f${i}::out`, cls: 'coreReg', lifetime: 'wire' },
        { sym: `f${i}::y`, cls: 'coreReg', lifetime: 'persistent' },
      ],
      code: [
        op('subs', S(prev), S(`f${i}::y`)),
        op('multri', P('ACC32'), I(0.25)),
        op('adds', P('ACC32'), S(`f${i}::y`)),
        op('cpy_cc', S(`f${i}::y`), P('ACC32')),
        op('cpy_cc', S(`f${i}::out`), P('ACC32')),
      ],
    });
  }
  spill.push({
    nodeId: 'out',
    blockType: 'io.output',
    resources: [],
    code: [op('cpy_sc', P('OUT0'), S('f19::out'))],
  });
  return [
    hand('hand-immediates', [
      {
        nodeId: 'a',
        blockType: 'test.imm',
        resources: [{ sym: 'a::x', cls: 'coreReg', lifetime: 'sample' }],
        code: [
          op('cpy_cs', S('a::x'), P('IN0')),
          op('multri', S('a::x'), I(0.5)),
          op('multri', S('a::x'), I(-1)),
          op('multri', S('a::x'), I(0.999999999534338)),
          op('addsi', P('ACC32'), I(1e-7)),
          op('addsi', P('ACC32'), I(-3.0517578125e-5)),
          op('macri', S('a::x'), I(0.123456789)),
          op('apa', I(-0.6), I(100)),
          op('sls', P('ACC32'), I(31)),
          op('sra', P('ACC32'), I(0)),
          op('wrdld', P('ACC32'), I(65535)),
          op('andi', P('ACC32'), I(0x4000)),
          op('addi', P('ACC32'), I(-32768)),
          op('ori', P('ACC32'), I(-1)),
          op('cpy_sc', P('OUT0'), S('a::x')),
        ],
      },
    ]),
    hand(
      'hand-presets',
      [
        {
          nodeId: 'a',
          blockType: 'test.presets',
          resources: [
            { sym: 'a::z1', cls: 'coreReg', lifetime: 'persistent' },
            { sym: 'a::z2', cls: 'coreReg', lifetime: 'persistent' },
            { sym: 'a::s', cls: 'coreReg', lifetime: 'persistent' },
            { sym: 'a::k', cls: 'coreReg', lifetime: 'persistent' },
            { sym: 'a::m', cls: 'mreg', lifetime: 'persistent' },
            { sym: 'a::lfo', cls: 'sineLfo', lifetime: 'persistent' },
            { sym: 'a::ramp', cls: 'rampLfo', lifetime: 'persistent' },
          ],
          code: [
            op('adds', S('a::z1'), S('a::z2')),
            op('xor', P('ACC32'), S('a::s')),
            op('cpy_cc', S('a::s'), P('ACC32')),
            op('or', S('a::k'), S('a::s')),
            op('cpy_cc', S('a::k'), P('ACC32')),
            op('cpy_mc', S('a::m'), S('a::s')),
            op('cpy_cs', P('ACC32'), S('a::lfo.S')),
            op('cpy_cs', P('ACC32'), S('a::ramp.R')),
          ],
        },
      ],
      [
        { sym: 'a::z1', value: 0, format: 'S.31' },
        { sym: 'a::z2', value: 0, format: 'S.31' },
        { sym: 'a::s', value: -1, format: 'S.31' },
        { sym: 'a::k', value: 123456, format: 'int' },
        { sym: 'a::m', value: 0.25, format: 'S.31' },
        { sym: 'a::lfo.F', value: 1e-7, format: 'S.31' },
        { sym: 'a::ramp.F', value: 0.0008333, format: 'S.31' },
      ],
    ),
    // A fixed-SFR preset (MAXTEMPO) and an integer preset above 2^31-1 (written in hex).
    hand(
      'hand-maxtempo-bigint',
      [
        {
          nodeId: 't',
          blockType: 'test.tap',
          resources: [{ sym: 't::k', cls: 'coreReg', lifetime: 'persistent' }],
          code: [op('cpy_cs', S('t::k'), P('TAPTEMPO')), op('cpy_sc', P('OUT0'), S('t::k'))],
        },
      ],
      [
        { sym: 'MAXTEMPO', value: 1920000, format: 'int' },
        { sym: 't::k', value: 0xc0000000, format: 'int' },
      ],
    ),
    hand('hand-subsymbols', [
      {
        nodeId: 'm',
        blockType: 'test.sub',
        resources: [
          { sym: 'm::l0', cls: 'sineLfo', lifetime: 'persistent' },
          { sym: 'm::l1', cls: 'sineLfo', lifetime: 'persistent', pin: 'lfo3' },
          { sym: 'm::r0', cls: 'rampLfo', lifetime: 'persistent' },
          { sym: 'm::r1', cls: 'rampLfo', lifetime: 'persistent' },
          { sym: 'm::line', cls: 'delay', size: 1, lifetime: 'persistent' },
          { sym: 'm::line2', cls: 'delay', size: 600, lifetime: 'persistent' },
          { sym: 'm::p', cls: 'delay', size: 4097, lifetime: 'persistent' },
          { sym: 'm::x', cls: 'coreReg', lifetime: 'sample' },
        ],
        code: [
          op('cpy_cs', S('m::x'), S('m::l1.C')),
          op('cpy_sc', S('m::l1.F'), S('m::x')),
          op('cpy_cs', S('m::x'), S('m::r1.R')),
          op('cpy_sc', S('m::r1.F'), S('m::x')),
          op('wrdel', S('m::line'), S('m::x')),
          op('wrdel', S('m::line2'), S('m::x')),
          op('wrdld', P('R15'), I(500)),
          op('chr', S('m::l0'), S('m::line2')),
          op('chr', S('m::l1.COS'), S('m::line2')),
          op('pitch', S('m::r0'), S('m::p')),
          op('pitch', S('m::r1'), S('m::p')),
          op('rddel', S('m::x'), S('m::line')),
          op('interp', P('ACC32'), S('m::line2')),
          op('cpy_sc', P('OUT0'), S('m::x')),
        ],
      },
    ]),
    hand('hand-spill', spill),
    hand('hand-raw', [
      {
        nodeId: 'raw',
        blockType: 'expert.raw',
        resources: [
          { sym: 'raw::t', cls: 'coreReg', lifetime: 'sample' },
          { sym: 'raw::lfo', cls: 'sineLfo', lifetime: 'persistent' },
          { sym: 'raw::d', cls: 'delay', size: 100, lifetime: 'persistent' },
        ],
        code: [
          { raw: 'cpy_cs {{t}}, {{lfo.S}} ; raw comment' },
          { raw: 'wrdel {{d}}, {{t}}' },
          { raw: 'chr {{lfo}}|cos, {{d}}' },
          { raw: 'jgez acc32, skip' },
          { raw: 'cpy_sc out0, {{ t }}' },
          { raw: 'skip:' },
          { raw: 'cpy_sc out1, acc32' },
        ],
      },
    ]),
  ];
}
