import { expect, it } from 'vitest';
import { withCurrent } from './choices';

it('lists a saved value that is not one of the usual choices (FR-GEN-04)', () => {
  expect(withCurrent([5, 10, 20], 7)).toEqual([5, 7, 10, 20]);
  expect(withCurrent([5, 10, 20], 100)).toEqual([5, 10, 20, 100]);
});

it('leaves the usual choices alone otherwise', () => {
  expect(withCurrent([5, 10, 20], 10)).toEqual([5, 10, 20]);
  expect(withCurrent([5, 10, 20], null)).toEqual([5, 10, 20]);
});
