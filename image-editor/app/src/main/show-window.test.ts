import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { showWhenDrawn } from './show-window';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function hiddenWindow() {
  const show = vi.fn();
  const isDestroyed = vi.fn(() => false);
  const win = Object.assign(new EventEmitter(), { show, isDestroyed, webContents: new EventEmitter() });
  showWhenDrawn(win as unknown as BrowserWindow);
  return { win, show, isDestroyed };
}

it('shows a window when its page is drawn, and only once', () => {
  const { win, show } = hiddenWindow();
  win.webContents.emit('did-finish-load');
  expect(show).not.toHaveBeenCalled();
  win.emit('ready-to-show');
  expect(show).toHaveBeenCalledTimes(1);
  vi.runAllTimers(); // someone may have hidden or minimised it since
  expect(show).toHaveBeenCalledTimes(1);
});

it('shows a window that never says its page is drawn, once the page has loaded (FR-BAT-01, FR-DOC-03)', () => {
  const { win, show } = hiddenWindow();
  vi.runAllTimers();
  expect(show).not.toHaveBeenCalled();
  win.webContents.emit('did-finish-load');
  vi.runAllTimers();
  expect(show).toHaveBeenCalledTimes(1);
});

it('leaves a window alone that was closed before it appeared', () => {
  const { win, show, isDestroyed } = hiddenWindow();
  win.webContents.emit('did-finish-load');
  isDestroyed.mockReturnValue(true);
  vi.runAllTimers();
  expect(show).not.toHaveBeenCalled();
});
