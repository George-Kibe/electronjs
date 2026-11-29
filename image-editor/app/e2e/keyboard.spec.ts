import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, newProfile, target } from './app';

const mac = process.platform === 'darwin';
/** How the app writes a shortcut on this platform (shared/keymap formatChord). */
const shown = (mods: Array<'Mod' | 'Alt' | 'Shift'>, key: string) =>
  mac
    ? mods
        .slice()
        .sort((a, b) => ['Alt', 'Shift', 'Mod'].indexOf(a) - ['Alt', 'Shift', 'Mod'].indexOf(b))
        .map((m) => ({ Mod: '⌘', Alt: '⌥', Shift: '⇧' })[m])
        .join('') + key
    : [...mods.map((m) => (m === 'Mod' ? 'Ctrl' : m)), key].join('+');

async function newDocument(win: Page): Promise<void> {
  await win.getByRole('spinbutton').nth(0).fill('300');
  await win.getByRole('spinbutton').nth(1).fill('200');
  await win.getByRole('button', { name: 'Create' }).click();
  await expect(win.locator('footer')).toContainText(/strokes RGBA/, { timeout: 15_000 });
}

/** The native menu item's accelerator (shown, not registered). */
const accelerator = (app: ElectronApplication, label: string) =>
  app.evaluate(({ Menu }, l) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const i of items) {
        if (i.label === l) return i;
        const inner = i.submenu && find(i.submenu.items);
        if (inner) return inner;
      }
    };
    return find(Menu.getApplicationMenu()!.items)?.accelerator ?? null;
  }, label);

test(`[${target}] keyboard shortcuts: change one, take one from another command, reset; the menu follows (FR-GEN-03)`, async () => {
  const profile = newProfile();
  const { app, win, close } = await launch([], profile);
  await newDocument(win);
  const layers = win.getByRole('listbox', { name: 'Layers' }).getByRole('option');
  await expect(layers).toHaveCount(1);
  expect(await accelerator(app, 'New Layer')).toBe('CmdOrCtrl+Shift+N');

  // Preferences › Keyboard: give New Layer Ctrl+Alt+N.
  await win.keyboard.press('ControlOrMeta+,');
  const prefs = win.getByRole('dialog', { name: 'Preferences' });
  await prefs.getByRole('tab', { name: 'Keyboard' }).click();
  await prefs.getByRole('searchbox', { name: 'Search shortcuts' }).fill('new layer');
  const row = prefs.getByRole('listitem', { name: 'New Layer', exact: true });
  await expect(row).toContainText(shown(['Mod', 'Shift'], 'N'));
  await row.getByRole('button', { name: 'Add a shortcut to New Layer' }).click();
  await expect(prefs.getByRole('status')).toContainText('Press the new shortcut');
  // Keys that keep their meaning are refused; Esc would cancel.
  await win.keyboard.press('ControlOrMeta+c');
  await expect(prefs.getByRole('status')).toContainText('keeps its own meaning');
  await win.keyboard.press('ControlOrMeta+Alt+n');
  await expect(row).toContainText(shown(['Mod', 'Alt'], 'N'));
  // Only the new one: the default goes.
  await row.getByRole('button', { name: `Remove ${shown(['Mod', 'Shift'], 'N')} from New Layer` }).click();
  await expect(row).not.toContainText(shown(['Mod', 'Shift'], 'N'));
  await prefs.getByRole('button', { name: 'Done' }).click();

  await win.keyboard.press('ControlOrMeta+Alt+n');
  await expect(layers).toHaveCount(2);
  await win.keyboard.press('ControlOrMeta+Shift+n'); // no longer New Layer
  await expect(layers).toHaveCount(2);
  await expect.poll(() => accelerator(app, 'New Layer')).toBe('CmdOrCtrl+Alt+N');

  // Taking Ctrl+J from Duplicate Layer: the app says who has it, Reassign moves it.
  await win.keyboard.press('ControlOrMeta+,');
  await prefs.getByRole('tab', { name: 'Keyboard' }).click();
  await prefs.getByRole('searchbox', { name: 'Search shortcuts' }).fill('layer');
  await prefs.getByRole('button', { name: 'Add a shortcut to New Layer' }).click();
  await win.keyboard.press('ControlOrMeta+j');
  await expect(prefs.getByRole('status')).toContainText(
    `${shown(['Mod'], 'J')} is used by Layer › Duplicate Layer`,
  );
  await prefs.getByRole('button', { name: 'Reassign' }).click();
  await expect(prefs.getByRole('listitem', { name: 'Duplicate Layer', exact: true })).not.toContainText(
    shown(['Mod'], 'J'),
  );
  await prefs.getByRole('button', { name: 'Done' }).click();
  await win.keyboard.press('ControlOrMeta+j');
  await expect(layers).toHaveCount(3); // a new (empty) layer, not a duplicate
  await expect.poll(() => accelerator(app, 'Duplicate Layer')).toBeNull();

  // Reset Duplicate Layer: Ctrl+J is on two commands again. Reassigning it to the Brush takes it from
  // both; Shift with it then switches to the Pencil, as Shift+B does.
  await win.keyboard.press('ControlOrMeta+,');
  await prefs.getByRole('tab', { name: 'Keyboard' }).click();
  const search = prefs.getByRole('searchbox', { name: 'Search shortcuts' });
  await search.fill('duplicate layer');
  await prefs.getByRole('button', { name: 'Reset Duplicate Layer' }).click();
  await search.fill('brush');
  await prefs.getByRole('button', { name: /^Add a shortcut to Brush/ }).click();
  await win.keyboard.press('ControlOrMeta+j');
  await prefs.getByRole('button', { name: 'Reassign' }).click();
  await prefs.getByRole('button', { name: 'Done' }).click();
  const options = win.getByRole('toolbar', { name: 'Tool options' });
  await win.keyboard.press('v');
  await expect(options).toContainText('Move');
  await win.keyboard.press('ControlOrMeta+j');
  await expect(options).toContainText('Brush');
  await win.keyboard.press('ControlOrMeta+Shift+j');
  await expect(options).toContainText('Pencil');
  await expect(layers).toHaveCount(3); // neither New Layer nor Duplicate Layer ran
  await close();

  // The changes are kept; Reset All brings the defaults back.
  const again = await launch([], profile);
  await expect.poll(() => accelerator(again.app, 'New Layer')).toBe('CmdOrCtrl+Alt+N');
  await again.win.keyboard.press('ControlOrMeta+,');
  const prefs2 = again.win.getByRole('dialog', { name: 'Preferences' });
  await prefs2.getByRole('tab', { name: 'Keyboard' }).click();
  await prefs2.getByRole('button', { name: 'Reset All' }).click();
  await expect.poll(() => accelerator(again.app, 'New Layer')).toBe('CmdOrCtrl+Shift+N');
  await expect.poll(() => accelerator(again.app, 'Duplicate Layer')).toBe('CmdOrCtrl+J');
  await expect(prefs2.getByRole('button', { name: 'Reset All' })).toBeDisabled();
  await again.close();
});
