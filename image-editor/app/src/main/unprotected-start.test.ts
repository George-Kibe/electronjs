import { expect, it, vi } from 'vitest';
import { acceptsNoSandbox } from './unprotected-start';

it('starts without the sandbox only if the user says so; Quit is the default and what Esc does (NFR-SEC-01)', async () => {
  const ask = vi.fn().mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 });
  expect(await acceptsNoSandbox(ask)).toBe(false);
  expect(await acceptsNoSandbox(ask)).toBe(true);
  const { buttons, defaultId, cancelId } = ask.mock.calls[0]![0];
  expect([buttons[defaultId], buttons[cancelId], buttons[1]]).toEqual(['Quit', 'Quit', 'Start Anyway']);
});
