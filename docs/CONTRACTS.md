# Contracts v0.11.0

The code is the source of truth: **`packages/contracts/src/*.ts`**. This file explains who produces and who
consumes each type, and the rules around them. Changing a contract means: Orchestrator approves, bump
`CONTRACTS_VERSION`, add an ADR to `DECISIONS.md`, and update this file in the same commit.

## Pipeline

```
 A3 canvas ──edits──▶ PatchGraph (A2) ──lower()──▶ IR (A2) ──codegen+allocate()──▶ AsmProgram (A1)
                                                                    │                      │
                                                         ResourceReport (A1)      assemble() (A1)
                                                                    │                      ▼
                                                              meters (A3)          ProgramImage (A1)
                                                                                 ┌─────────┼──────────────┐
                                                                     AudioEngine (A4)  toHex() (A1)  ProgrammerBackend (A4)
                                                                      └ Emulator (A1)   └ exporters (A4)
```

## Types, owners, consumers

| Type                                                                              | File         | Produced by            | Consumed by                                         | Notes                                                                                                                       |
| --------------------------------------------------------------------------------- | ------------ | ---------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `Diagnostic`                                                                      | `common.ts`  | everyone               | A3                                                  | `message` is for a beginner; `detail` is for an expert; link a lesson with `lessonRef`                                      |
| `ChipLimits`, `Fact<T>`, `FixedFormat`                                            | `chip.ts`    | A1 (from datasheet)    | A1, A3                                              | every value carries `verified` and `source`                                                                                 |
| `PatchGraph`, `GraphNode`, `GraphEdge`, `ParamBinding`, `ProjectFile`, `Snapshot` | `graph.ts`   | A2                     | A3, A4 (save/load)                                  | `pot`/`switch`/`tap`/`lfo` bindings are sugar; lowering expands them into hidden control nodes                              |
| `BlockDef`, `ParamDef`, `PortDef`, `BlockDocs`, `CodegenContext`                  | `blocks.ts`  | A2                     | A3 (palette, inspector, docs), A1 (reviews codegen) | a block without complete `docs` fails CI                                                                                    |
| `IR`, `IRInstance`, `IRLine`, `Operand`, `ResourceRequest`                        | `ir.ts`      | A2 (`lower(graph)`)    | A1 (`compile(ir)`)                                  | must be structured-clone safe; deterministic order                                                                          |
| `ResourceReport`                                                                  | `ir.ts`      | A1                     | A3                                                  | instructions, INSCLKs (ADR-008), core regs, MREGs, delay words, sine/ramp LFOs; `unknown` kinds show as "unknown" (ADR-014) |
| `AsmProgram`, `AsmLine`                                                           | `image.ts`   | A1                     | A3 (code pane), A4 (`.fxc` export)                  | each line carries `origin` for block highlighting                                                                           |
| `ProgramImage`, `AssembleResult`, `Toolchain`                                     | `image.ts`   | A1                     | A4                                                  | `sections` are byte-exact; `digest` is SHA-256                                                                              |
| `Emulator`, `ControlState`                                                        | `audio.ts`   | A1                     | A4 (AudioWorklet)                                   | no allocation inside `process()`                                                                                            |
| `AudioEngine`, `AudioSource`, `Meter`                                             | `audio.ts`   | A4                     | A3                                                  | the UI never touches the emulator directly                                                                                  |
| `ProgrammerBackend`, `DeviceInfo`                                                 | `devices.ts` | A4                     | A3                                                  | takes a `DeviceInfo` (brief's signature extended, ADR-006); adds `stopRam`                                                  |
| `LessonScript`, `LessonStep`, `GoalCheck`                                         | `lessons.ts` | Orchestrator (content) | A3 (engine)                                         | lessons are data: `content/lessons/<id>.md` + `<id>.json`                                                                   |

## Function surfaces (to be exported by each package)

| Package                 | Export                        | Signature                                                                                                                 |
| ----------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `@fxstudio/fxcore-core` | `toolchain`                   | `Toolchain`                                                                                                               |
|                         | `compile`                     | `(ir: IR, opts?: { delayStyle?: 'mem' \| 'address' }) => { asm; report; diagnostics }` (ADR-014)                          |
|                         | `createEmulator`              | `(sampleRate: number) => Emulator`                                                                                        |
|                         | `FXCORE_LIMITS`               | `ChipLimits`                                                                                                              |
| `@fxstudio/graph`       | `lower`                       | `(g: PatchGraph, defs: ReadonlyMap<BlockType, BlockDef>) => { ir: IR; diagnostics: Diagnostic[] }`                        |
|                         | `connect`                     | `(g, from: PortRef, to: PortRef, defs?, id?) => …` — wiring into a param port stores a `wire` binding (ADR-011, ADR-013)  |
|                         | `validateEdge`                | `(g, from: PortRef, to: PortRef, defs) => Diagnostic \| null`                                                             |
|                         | `loadProject` / `saveProject` | `(json: string, defs?) => ProjectFile` (runs file and block migrations) / `(p: ProjectFile) => string` (stable key order) |
| `@fxstudio/blocks`      | `BLOCKS`                      | `ReadonlyMap<BlockType, BlockDef>`                                                                                        |
| `@fxstudio/audio`       | `createAudioEngine`           | `(ctx: AudioContext, factory: EmulatorFactory, opts?) => AudioEngine`                                                     |
| `@fxstudio/programmers` | `BACKENDS`                    | `ProgrammerBackend[]` in priority order; `createBackends({ fs, hexSerializer })` builds them with platform ports          |

## Rules

1. **Determinism.** The same `PatchGraph` produces the same `ProgramImage.digest`, on every machine. No `Date`,
   `Math.random`, `Map` iteration over insertion order from user input, or locale-dependent formatting anywhere
   in the pipeline.
2. **Engineering units at the edges.** `ParamBinding` and `Operand.imm` are in engineering units (Hz, ms, dB, 0..1).
   Only A1 converts to fixed-point.
3. **Symbols.** IR symbol names are `${nodeId}::${local}`. Only A1 assigns physical registers. LFO and delay
   sub-symbols (`.S`, `.C`, `.F`, `.COS`, `.R`) follow the table in `ir.ts` (ADR-013).
4. **No hardware facts outside A1** except the I/O protocols A4 implements, and those must cite a document.
5. **Fakes.** Until A1 ships real implementations, other agents code against the interfaces with local fakes kept
   in their own `test/` folders. Never import another agent's internals; import only the package root.

- **0.11.0 (ADR-029):** `PlayerPayload.pressSwitches?`: switches a toggle-mode Switch block reads show as press buttons.
- **0.10.0 (ADR-027):** `PlayerPayload`, `PlayerControlLabel`, `PLAYER_PAYLOAD_VERSION`: the client test player (`packages/player`, `renderPlayerHtml`).
- **0.9.0 (ADR-024):** `MAXTEMPO_PRESET_SYM`; `IRPreset.sym` may name the fixed settable register MAXTEMPO (header preset, format `'int'`, 1..2^31-1).
- **0.8.0 (ADR-018):** live source `input`/`gainDb`; optional `AudioEngine.listInputs`, `onInputMeter`, `latencyMs`; `AudioInputDevice`.
