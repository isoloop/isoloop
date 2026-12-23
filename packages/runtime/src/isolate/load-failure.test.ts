import { describe, expect, it } from 'vitest';
import { isFetchFailure } from './load-failure';

describe('isFetchFailure', () => {
  it('takes each engine’s failed-fetch TypeError for a fetch failure', () => {
    for (const message of [
      'Failed to fetch dynamically imported module: https://cdn.test/a.js',
      'error loading dynamically imported module: https://cdn.test/a.js',
      'Importing a module script failed.',
      'Cross-origin script load denied by Cross-Origin Resource Sharing policy.',
    ])
      expect(isFetchFailure(new TypeError(message))).toBe(true);
  });

  it('takes an error the module threw for no fetch failure, TypeError included', () => {
    expect(isFetchFailure(new Error('boom'))).toBe(false);
    expect(isFetchFailure(new TypeError("Cannot read properties of null (reading 'x')"))).toBe(
      false,
    );
    expect(isFetchFailure(new SyntaxError("Unexpected token ';'"))).toBe(false);
    expect(isFetchFailure('Failed to fetch dynamically imported module')).toBe(false);
  });

  it('takes this engine’s rejection for a missing module for a fetch failure', async () => {
    const err = await import(
      /* @vite-ignore */ new URL('./missing-652.js', location.href).href
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(isFetchFailure(err)).toBe(true);
  });
});
