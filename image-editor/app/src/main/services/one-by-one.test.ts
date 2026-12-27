import { describe, expect, it } from 'vitest';
import { oneByOne } from './one-by-one';

describe('oneByOne', () => {
  it('starts each job when the one before it has ended, also when that one failed', async () => {
    const run = oneByOne();
    const log: string[] = [];
    const job = (name: string, ms: number, fails = false) =>
      run(async () => {
        log.push(`${name} starts`);
        await new Promise((r) => setTimeout(r, ms));
        log.push(`${name} ends`);
        if (fails) throw new Error(`${name} failed`);
      });
    const results = await Promise.allSettled([job('a', 10), job('b', 5, true), job('c', 0)]);
    expect(log).toEqual(['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  });
});
