import { describe, expect, it } from 'vitest';
import { deliveryProblem } from './delivery';

describe('deliveryProblem', () => {
  it('accepts an empty setting, windows from 0 to 1,000 ms and caps from 1 to 1,000', () => {
    for (const ok of [
      {},
      { windowMs: 0 },
      { windowMs: 1 },
      { windowMs: 1000 },
      { max: 1 },
      { max: 1000 },
    ])
      expect(deliveryProblem(ok)).toBeUndefined();
  });

  it('names what is wrong', () => {
    expect(deliveryProblem(null)).toMatch(/must be an object/);
    expect(deliveryProblem([])).toMatch(/must be an object/);
    for (const windowMs of [-1, 1001, 1.5, Number.NaN, '1'])
      expect(deliveryProblem({ windowMs })).toMatch(/windowMs must be an integer from 0 to 1000/);
    for (const max of [0, 1001, 2.5, '64'])
      expect(deliveryProblem({ max })).toMatch(/max must be an integer from 1 to 1000/);
  });
});
