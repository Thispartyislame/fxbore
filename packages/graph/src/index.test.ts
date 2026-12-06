import { describe, expect, it } from 'vitest';
import { CONTRACTS_VERSION } from '@fxstudio/contracts';

describe('@fxstudio/graph scaffold', () => {
  it('links to contracts', () => {
    expect(CONTRACTS_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
