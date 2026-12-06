# docs/reference (local only)

Everything in this folder except this README is **gitignored**. It holds reference
material that we may read and test against but must not redistribute.

| Folder / file | Source | License | Use |
|---|---|---|---|
| `ftxnoize-FXCore/` | github.com/ftxnoize/FXCore | none shown | test fixtures, reading only |
| `Sandbox-FXCore/` | github.com/DisasterAreaDesigns/Sandbox-FXCore | MIT **plus** a proprietary porting notice covering `assembler/fxcore-emu.js`, `fxcore-sim.js` and other files ported from Experimental Noize `fxcoreasmlite` | black-box oracle only until ADR-004 is resolved |
| `FXCore-datasheet.pdf` | Steve | — | **missing**: ground truth for ISA, registers, formats |
| `FXCore-Instruction-Set-2025.pdf` | Steve | — | **present**: v1.2, encodings and semantics |
| `FXCore-assembler-guide.pdf` | Steve | — | **missing** |
| `golden/` | Steve, from official FXCore Asm | — | **missing**: `.hex` outputs for every `Complete_FXC/*.fxc` |

Fetch the two git repos with:

    git clone --depth 1 https://github.com/ftxnoize/FXCore docs/reference/ftxnoize-FXCore
    git clone --depth 1 https://github.com/DisasterAreaDesigns/Sandbox-FXCore docs/reference/Sandbox-FXCore
