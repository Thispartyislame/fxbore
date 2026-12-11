/**
 * Is a modal dialog (Home, Welcome, "Save first?", "Send to a client…") showing? Then keys like Delete and
 * Ctrl+Z must not change the patch hidden behind it.
 */
export function modalOpen(): boolean {
  return typeof document !== 'undefined' && document.querySelector('dialog[open]') !== null;
}
