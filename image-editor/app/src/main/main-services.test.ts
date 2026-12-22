import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { MENU_COMMANDS } from '@shared/menu';
import { CloseGuard } from './close-guard';
import { effectiveKeymap } from '@shared/keymap';
import { menuTemplate } from './menu';
import { offerReload } from './renderer-gone';
import { writeAtomic } from './services/atomic-write';
import { FileRefRegistry } from './services/file-refs';

const dir = mkdtempSync(join(tmpdir(), 'ie-main-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('writeAtomic (NFR-REL-01)', () => {
  it('replaces the file and leaves no temp files behind', async () => {
    const target = join(dir, 'a.iep');
    writeFileSync(target, 'old');
    await writeAtomic(target, new TextEncoder().encode('new'));
    expect(readFileSync(target, 'utf8')).toBe('new');
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('keeps the original when the write cannot complete', async () => {
    const target = join(dir, 'missing-folder', 'b.iep');
    await expect(writeAtomic(target, new Uint8Array(1))).rejects.toThrow();
  });
});

describe('FileRefRegistry', () => {
  it('only lets save targets be created in existing folders', () => {
    const refs = new FileRefRegistry();
    expect(refs.registerSaveTarget(join(dir, 'new.png')).displayName).toBe('new.png');
    expect(() => refs.registerSaveTarget(join(dir, 'nope', 'x.png'))).toThrow();
    expect(() => refs.registerSaveTarget(dir)).toThrow(); // a folder is not a file
  });
});

describe('CloseGuard (FR-DOC-11)', () => {
  const setup = () => {
    const ask = vi.fn();
    const actions = { close: vi.fn(), quit: vi.fn() };
    return { guard: new CloseGuard(ask, actions), ask, actions, event: { preventDefault: vi.fn() } };
  };

  it('lets a clean window close', () => {
    const { guard, ask, event } = setup();
    guard.onClose(event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
  });

  it('stops closing with unsaved changes, asks the renderer, then closes when allowed', () => {
    const { guard, ask, actions, event } = setup();
    guard.setEdited(true);
    guard.onClose(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(ask).toHaveBeenCalledOnce();
    guard.allowClose();
    expect(actions.close).toHaveBeenCalled();
    expect(actions.quit).not.toHaveBeenCalled();
    const again = { preventDefault: vi.fn() };
    guard.onClose(again); // the real close after allowClose() goes through
    expect(again.preventDefault).not.toHaveBeenCalled();
  });

  it('resumes quitting after the prompt when the close came from Quit', () => {
    const { guard, actions, event } = setup();
    guard.setEdited(true);
    guard.onBeforeQuit();
    guard.onClose(event);
    guard.allowClose();
    expect(actions.quit).toHaveBeenCalled();
  });
});

describe('a page that crashed (ADR-0013, FR-DOC-10)', () => {
  const setup = (response: number, destroyed = false) => {
    const win = { isDestroyed: vi.fn(() => destroyed), setDocumentEdited: vi.fn(), close: vi.fn() };
    const actions = { ask: vi.fn(async () => ({ response })), reload: vi.fn() };
    const askRenderer = vi.fn();
    const guard = new CloseGuard(askRenderer, { close: vi.fn(), quit: vi.fn() });
    guard.setEdited(true);
    return { win, actions, guard, askRenderer };
  };

  it('offers to reload, and no longer waits for the page before closing', async () => {
    const { win, actions, guard, askRenderer } = setup(0);
    await offerReload(win, guard, 'crashed', actions);
    expect(actions.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        buttons: ['Reload', 'Close Window'],
        message: 'This window stopped working.',
      }),
    );
    expect(actions.reload).toHaveBeenCalledOnce();
    expect(win.close).not.toHaveBeenCalled();
    const event = { preventDefault: vi.fn() };
    guard.onClose(event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(askRenderer).not.toHaveBeenCalled();
  });

  it('closes the window when asked to, and says so when memory ran out', async () => {
    const { win, actions, guard } = setup(1);
    await offerReload(win, guard, 'oom', actions);
    expect(actions.ask).toHaveBeenCalledWith(
      expect.objectContaining({ detail: expect.stringMatching(/ran out of memory/) }),
    );
    expect(win.close).toHaveBeenCalledOnce();
    expect(actions.reload).not.toHaveBeenCalled();
  });

  it('stays quiet when the page ended normally or the window is gone', async () => {
    const normal = setup(0);
    await offerReload(normal.win, normal.guard, 'clean-exit', normal.actions);
    expect(normal.guard.isEdited).toBe(true);
    const gone = setup(0, true);
    await offerReload(gone.win, gone.guard, 'killed', gone.actions);
    expect([normal, gone].map((s) => s.actions.ask.mock.calls.length)).toEqual([0, 0]);
  });
});

describe('menu', () => {
  it('sends every command, shows accelerators without registering them', () => {
    const sent: string[] = [];
    type Item = ReturnType<typeof menuTemplate>[number];
    const walk = (list: Item[]): Item[] =>
      list.flatMap((m) => (Array.isArray(m.submenu) ? [m, ...walk(m.submenu)] : [m]));
    const items = walk(menuTemplate('linux', (id) => sent.push(id)));
    for (const item of items) (item.click as (() => void) | undefined)?.();
    expect(new Set(sent)).toEqual(new Set(MENU_COMMANDS));
    for (const item of items.filter((i) => i.accelerator && !i.role))
      expect(item.registerAccelerator).toBe(false);
  });

  it('leaves Ctrl/⌘+W to File › Close (a tab) on every platform', () => {
    for (const platform of ['linux', 'win32', 'darwin'] as const) {
      type Item = ReturnType<typeof menuTemplate>[number];
      const walk = (list: Item[]): Item[] =>
        list.flatMap((m) => (Array.isArray(m.submenu) ? [m, ...walk(m.submenu)] : [m]));
      const items = walk(menuTemplate(platform, () => undefined));
      expect(
        items.filter((i) => i.role === 'close' || i.role === 'windowMenu'),
        platform,
      ).toEqual([]);
      expect(items.filter((i) => i.accelerator === 'CmdOrCtrl+W').map((i) => i.label)).toEqual(['Close']);
    }
  });

  it("shows the keymap's first shortcut per command, and the user's once changed (FR-GEN-03)", () => {
    type Item = ReturnType<typeof menuTemplate>[number];
    const walk = (list: Item[]): Item[] =>
      list.flatMap((m) => (Array.isArray(m.submenu) ? [m, ...walk(m.submenu)] : [m]));
    const accel = (items: Item[], label: string) => items.find((i) => i.label === label)?.accelerator;
    const plain = walk(menuTemplate('linux', () => undefined));
    expect(accel(plain, 'New Layer')).toBe('CmdOrCtrl+Shift+N');
    expect(accel(plain, 'Grid')).toBe("CmdOrCtrl+'");
    const custom = walk(
      menuTemplate(
        'linux',
        () => undefined,
        undefined,
        effectiveKeymap({ 'layer.new': ['Mod+Alt+N'], 'layer.duplicate': [] }),
      ),
    );
    expect(accel(custom, 'New Layer')).toBe('CmdOrCtrl+Alt+N');
    expect(accel(custom, 'Duplicate Layer')).toBeUndefined();
  });

  it('adds the app menu on macOS', () => {
    expect(menuTemplate('darwin', () => undefined)[0]!.label).toBe('ImageEditor');
  });

  it('offers Check for Updates in the app menu on macOS and in Help elsewhere (FR-GEN-05)', () => {
    const find = (platform: NodeJS.Platform) => {
      const sent: string[] = [];
      const menu = menuTemplate(platform, (id) => sent.push(id));
      const holder = menu.find(
        (m) => Array.isArray(m.submenu) && m.submenu.some((i) => i.label === 'Check for Updates…'),
      );
      return holder?.label;
    };
    expect(find('darwin')).toBe('ImageEditor');
    expect(find('win32')).toBe('Help');
    expect(find('linux')).toBe('Help');
    expect(menuTemplate('darwin', () => undefined).some((m) => m.label === 'Help')).toBe(false);
  });
});
