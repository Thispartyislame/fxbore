import type { Diagnostic } from '@fxstudio/contracts';

/** Error thrown by programmer backends. `diagnostics` are ready to show (beginner message + expert detail). */
export class ProgrammerError extends Error {
  readonly diagnostics: Diagnostic[];

  constructor(diagnostics: Diagnostic[]) {
    super(diagnostics.map((d) => (d.detail ? `${d.message} (${d.detail})` : d.message)).join('\n'));
    this.name = 'ProgrammerError';
    this.diagnostics = diagnostics;
  }

  static of(code: string, message: string, detail?: string): ProgrammerError {
    return new ProgrammerError([{ severity: 'error', code, message, ...(detail ? { detail } : {}) }]);
  }
}
