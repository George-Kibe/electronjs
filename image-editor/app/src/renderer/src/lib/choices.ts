/** The choices of a list, with the saved value among them even when it is not one of the usual ones. */
export function withCurrent(choices: readonly number[], current: number | null): number[] {
  if (current === null || choices.includes(current)) return [...choices];
  return [...choices, current].sort((a, b) => a - b);
}
