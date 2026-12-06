import type { Diagnostic, Slot } from '@fxstudio/contracts';
import { ProgrammerError } from './errors.ts';
import { validateIntelHex } from './intel-hex.ts';
import { isSlot, slotFileName } from './sandbox-names.ts';

export interface BankEntry {
  slot: Slot;
  hexText: string;
}

/**
 * Bank export (brief §4.5): up to 16 programs, one per slot, as the files a Sandbox drive expects
 * ("0.hex" .. "F.hex"; see sandbox-names.ts for the naming source). Keys are in slot order.
 *
 * Throws `ProgrammerError` if a slot is invalid or used twice, or any hex text is malformed, so a bank is
 * either exported whole or not at all. Zip/folder packaging is done by the caller.
 */
export function bankFileMap(entries: readonly BankEntry[]): Record<string, string> {
  const diagnostics: Diagnostic[] = [];
  const bySlot = new Map<Slot, string>();
  if (entries.length > 16) {
    diagnostics.push({
      severity: 'error',
      code: 'BANK_TOO_MANY',
      message: 'A bank holds at most 16 programs.',
      detail: `Got ${entries.length} entries.`,
    });
  }
  for (const { slot, hexText } of entries) {
    if (!isSlot(slot)) {
      diagnostics.push({
        severity: 'error',
        code: 'PROG_BAD_SLOT',
        message: 'That program slot does not exist.',
        detail: `Slot ${String(slot)} is not 0..15.`,
      });
      continue;
    }
    if (bySlot.has(slot)) {
      diagnostics.push({
        severity: 'error',
        code: 'BANK_DUPLICATE_SLOT',
        message: `Two programs are assigned to slot ${slot}. Each slot can hold only one.`,
      });
      continue;
    }
    const check = validateIntelHex(hexText);
    if (!check.ok) {
      diagnostics.push(
        ...check.diagnostics.map((d) => ({ ...d, detail: `${slotFileName(slot)}: ${d.detail ?? ''}` })),
      );
      continue;
    }
    bySlot.set(slot, hexText);
  }
  if (diagnostics.length > 0) throw new ProgrammerError(diagnostics);

  const out: Record<string, string> = {};
  for (const slot of [...bySlot.keys()].sort((a, b) => a - b)) out[slotFileName(slot)] = bySlot.get(slot)!;
  return out;
}
