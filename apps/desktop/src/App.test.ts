import { describe, expect, it } from 'vitest';
import { App } from './App.tsx';

describe('desktop scaffold', () => {
  it('exports App', () => expect(typeof App).toBe('function'));
});
