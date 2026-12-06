#!/usr/bin/env bash
# Regenerate golden .hex/.lst files with the official FXCore assembler (ADR-012).
# Needs: .NET 8 runtime, the official tools unpacked under $FXCORE_REFERENCE_DIR/official-tools-2026.1,
# and the example programs under $FXCORE_REFERENCE_DIR/ftxnoize-FXCore/Complete_FXC. Output stays local.
set -euo pipefail
REF="${FXCORE_REFERENCE_DIR:-$(cd "$(dirname "$0")/.." && pwd)/docs/reference}"
ASM="$REF/official-tools-2026.1/FXCore/FXCoreCmdAsm.dll"
SRC="$REF/ftxnoize-FXCore/Complete_FXC"
OUT="$REF/golden"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
[ -f "$ASM" ] || { echo "Official assembler not found at $ASM" >&2; exit 1; }
cp "$SRC"/*.fxc "$WORK"/
mkdir -p "$OUT"
for f in "$WORK"/*.fxc; do
  (cd "$WORK" && dotnet "$ASM" -a "$(basename "$f")" >/dev/null)
done
cp "$WORK"/*.hex "$WORK"/*.lst "$OUT"/
echo "FXCoreCmdAsm 2026.1, flag -a, sources: Complete_FXC" > "$OUT/PROVENANCE.txt"
echo "Wrote $(ls "$OUT"/*.hex | wc -l) hex files to $OUT"
