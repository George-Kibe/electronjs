import AxeBuilder from '@axe-core/playwright';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { PRODUCT_NAME } from '../src/shared/constants';
import { launch, target } from './app';

/**
 * NFR-UX-01: WCAG 2.2 AA on the chrome (docs/03 §7). axe-core (a test-only dependency, ADR-0012) checks
 * every surface: the windows, each tool's options bar, the dialogs, a floating panel. The canvas is a picture
 * with a text alternative; it is checked for that name, not for contrast.
 */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

async function expectAccessible(page: Page, where: string): Promise<void> {
  // Legacy mode: axe runs in the page itself (Electron cannot open the helper page it would use otherwise).
  const result = await new AxeBuilder({ page }).withTags(TAGS).setLegacyMode(true).analyze();
  const found = result.violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.help} — ${v.nodes
        .map((n) => {
          // What is in the way (target-size: the elements that cover or crowd it).
          const related = n.any
            .flatMap((c) => c.relatedNodes ?? [])
            .map((r) => r.html.slice(0, 140))
            .join(' | ');
          return `${n.target.join(' ')} [${n.failureSummary?.replace(/\s+/g, ' ')}]${related ? ` near: ${related}` : ''}`;
        })
        .join(', ')}`,
  );
  // Soft: every surface is audited and reported in one run (some findings appear on one platform only).
  expect.soft(found, `${where}: WCAG 2.2 AA violations`).toEqual([]);
}

async function menu(app: ElectronApplication, path: string[]): Promise<void> {
  await app.evaluate(({ Menu, BrowserWindow }, labels) => {
    let items = Menu.getApplicationMenu()!.items;
    let item;
    for (const label of labels) {
      item = items.find((i) => i.label === label)!;
      items = item.submenu?.items ?? [];
    }
    item!.click(undefined, BrowserWindow.getAllWindows()[0], undefined as never);
  }, path);
}

test(`[${target}] accessibility: every window, options bar and dialog meets WCAG 2.2 AA (NFR-UX-01)`, async () => {
  test.setTimeout(240_000);
  const { app, win, close, pages } = await launch();
  try {
    await expectAccessible(win, 'welcome');
    await win.getByRole('spinbutton').nth(0).fill('300');
    await win.getByRole('spinbutton').nth(1).fill('200');
    await win.getByRole('button', { name: 'Create' }).click();
    await expect(win.locator('footer')).toContainText(/strokes RGBA/, { timeout: 15_000 });
    await expect(win.getByRole('img', { name: /Canvas, 300 by 200 pixels/ })).toBeVisible();

    // Each tool's options bar.
    for (const [key, name] of [
      ['b', 'Brush'],
      ['e', 'Eraser'],
      ['m', 'Marquee'],
      ['l', 'Lasso'],
      ['w', 'Magic Wand'],
      ['c', 'Crop'],
      ['g', 'Paint Bucket'],
      ['t', 'Type'],
      ['u', 'Shape'],
      ['s', 'Clone Stamp'],
      ['i', 'Eyedropper'],
      ['r', 'Rotate View'],
      ['v', 'Move'],
    ] as const) {
      await win.keyboard.press(key);
      await expect(win.getByRole('toolbar', { name: 'Tool options' })).toContainText(name);
      await expectAccessible(win, `${name} options`);
    }
    await win.keyboard.press('ControlOrMeta+t');
    await expectAccessible(win, 'Free Transform options');
    await win.keyboard.press('Escape');

    // Dialogs.
    const dialogs: Array<[string[], string]> = [
      [['Image', 'Image Size…'], 'Image Size'],
      [['Image', 'Canvas Size…'], 'Canvas Size'],
      [['Image', 'Adjustments', 'Levels…'], 'Levels'],
      [['Image', 'Adjustments', 'Hue/Saturation…'], 'Hue/Saturation'],
      [['Filter', 'Blur', 'Gaussian Blur…'], 'Gaussian Blur'],
      [['Layer', 'Layer Style', 'Layer Style…'], 'Layer Style'],
    ];
    for (const [path, title] of dialogs) {
      await menu(app, path);
      await expect(win.getByRole('dialog', { name: new RegExp(title) })).toBeVisible();
      await expectAccessible(win, `${title} dialog`);
      await win.keyboard.press('Escape');
      await expect(win.getByRole('dialog')).toHaveCount(0);
    }
    await win.getByRole('button', { name: /^Foreground colour/ }).click();
    await expect(win.getByRole('dialog')).toBeVisible();
    await expectAccessible(win, 'colour picker');
    await win.keyboard.press('Escape');
    // Save / Load Selection.
    await win.keyboard.press('ControlOrMeta+a');
    await menu(app, ['Select', 'Save Selection…']);
    await expect(win.getByRole('dialog', { name: 'Save Selection' })).toBeVisible();
    await expectAccessible(win, 'Save Selection dialog');
    await win.getByRole('dialog', { name: 'Save Selection' }).getByRole('button', { name: 'OK' }).click();
    await menu(app, ['Select', 'Load Selection…']);
    await expect(win.getByRole('dialog', { name: 'Load Selection' })).toBeVisible();
    await expectAccessible(win, 'Load Selection dialog');
    await win.keyboard.press('Escape');

    // Third-Party Licenses, with a component open.
    await menu(app, [process.platform === 'darwin' ? PRODUCT_NAME : 'Help', 'Third-Party Licenses…']);
    const licenses = win.getByRole('dialog', { name: 'Third-Party Licenses' });
    await licenses.getByText(/^react /).click();
    await expect(licenses.getByLabel(/^License text/)).toBeVisible();
    await expectAccessible(win, 'Third-Party Licenses dialog');
    await win.keyboard.press('Escape');

    // Preferences, every section.
    await win.keyboard.press('ControlOrMeta+,');
    const prefs = win.getByRole('dialog', { name: 'Preferences' });
    for (const tab of ['General', 'Keyboard', 'Performance', 'Files', 'Updates', 'AI models', 'Privacy']) {
      await prefs.getByRole('tab', { name: tab }).click();
      await expectAccessible(win, `Preferences › ${tab}`);
    }
    await prefs.getByRole('button', { name: 'Done' }).click();

    // A floating panel.
    await win
      .getByRole('complementary', { name: 'Panels' })
      .getByRole('button', { name: 'Float History' })
      .click();
    await expect(win.getByRole('region', { name: 'History panel' })).toBeVisible();
    await expectAccessible(win, 'floating History panel');

    // The Export dialog and the Batch window.
    await win.keyboard.press('ControlOrMeta+Alt+Shift+w');
    await expect(win.getByRole('dialog')).toBeVisible();
    await expectAccessible(win, 'Export dialog');
    await win.keyboard.press('Escape');
    await menu(app, ['File', 'Automate', 'Batch…']);
    await expect.poll(() => pages().length, { timeout: 20_000 }).toBe(2);
    const batch = pages().find((p) => p.url().includes('window=batch'))!;
    await expect(batch.getByRole('heading', { name: 'Batch' })).toBeVisible();
    await batch.getByRole('combobox', { name: 'Add action' }).selectOption('resize');
    await batch.getByRole('combobox', { name: 'Add action' }).selectOption('watermarkText');
    await expectAccessible(batch, 'Batch window');
  } finally {
    await close(); // also when an audit fails
  }
});
