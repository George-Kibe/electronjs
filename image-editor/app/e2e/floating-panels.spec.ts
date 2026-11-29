import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, newProfile, target } from './app';

async function newDocument(win: Page): Promise<void> {
  await win.getByRole('spinbutton').nth(0).fill('300');
  await win.getByRole('spinbutton').nth(1).fill('200');
  await win.getByRole('button', { name: 'Create' }).click();
  await expect(win.locator('footer')).toContainText(/strokes RGBA/, { timeout: 15_000 });
}

test(`[${target}] floating panels: float, move, resize, collapse, keep, dock again (M4 slice 4b)`, async () => {
  const profile = newProfile();
  const { win, close } = await launch([], profile);
  await newDocument(win);
  const dock = win.getByRole('complementary', { name: 'Panels' });
  const floating = win.getByRole('region', { name: 'History panel' });
  await expect(dock.getByRole('button', { name: 'History', exact: true })).toBeVisible();
  await expect(floating).toHaveCount(0);

  // Float it: out of the dock, a palette with the same content.
  await dock.getByRole('button', { name: 'Float History' }).click();
  await expect(floating).toBeVisible();
  await expect(floating.getByRole('list', { name: 'History' })).toBeVisible();
  await expect(dock.getByRole('button', { name: 'History', exact: true })).toHaveCount(0);

  // Drag its header to move it.
  const before = (await floating.boundingBox())!;
  const title = floating.getByRole('button', { name: 'History', exact: true });
  const grip = (await title.boundingBox())!;
  await win.mouse.move(grip.x + 20, grip.y + grip.height / 2);
  await win.mouse.down();
  await win.mouse.move(grip.x - 180, grip.y + grip.height / 2 - 60, { steps: 8 }); // up: it starts at the bottom
  await win.mouse.up();
  await expect.poll(async () => Math.round((await floating.boundingBox())!.x - before.x)).toBe(-200);
  await expect.poll(async () => Math.round((await floating.boundingBox())!.y - before.y)).toBe(-60);
  await expect(floating.getByRole('list', { name: 'History' })).toBeVisible(); // the drag did not collapse it

  // Resize from the keyboard (the corner); Alt+arrows on the title move it.
  await floating.getByRole('separator', { name: 'Resize History panel' }).focus();
  for (let i = 0; i < 3; i++) await win.keyboard.press('ArrowRight');
  await expect.poll(async () => Math.round((await floating.boundingBox())!.width - before.width)).toBe(30);
  await title.focus();
  await win.keyboard.press('Alt+ArrowUp');
  await expect.poll(async () => Math.round((await floating.boundingBox())!.y - before.y)).toBe(-70);

  // A click on the title collapses it, as in the dock.
  await title.click();
  await expect(title).toHaveAttribute('aria-expanded', 'false');
  await title.click();
  await expect(title).toHaveAttribute('aria-expanded', 'true');
  const placed = (await floating.boundingBox())!;
  // The layout is saved 300 ms after the last change.
  const saved = () => {
    try {
      const panels = JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8')).workspace.panels ?? [];
      return panels.find((p: { id: string }) => p.id === 'history')?.float?.x ?? null;
    } catch {
      return null;
    }
  };
  await expect.poll(saved).toBe(Math.round(placed.x));
  await close();

  // Kept with the workspace.
  const again = await launch([], profile);
  await newDocument(again.win);
  const floating2 = again.win.getByRole('region', { name: 'History panel' });
  await expect(floating2).toBeVisible();
  await expect.poll(async () => Math.round((await floating2.boundingBox())!.x)).toBe(Math.round(placed.x));

  // ⇥ docks it; floated again, dropping its header on the dock docks it too.
  const dock2 = again.win.getByRole('complementary', { name: 'Panels' });
  await floating2.getByRole('button', { name: 'Dock History' }).click();
  await expect(floating2).toHaveCount(0);
  await expect(dock2.getByRole('button', { name: 'History', exact: true })).toBeVisible();
  await dock2.getByRole('button', { name: 'Float History' }).click();
  const title2 = floating2.getByRole('button', { name: 'History', exact: true });
  const g = (await title2.boundingBox())!;
  const target = (await dock2.getByRole('button', { name: 'Layers', exact: true }).boundingBox())!;
  await again.win.mouse.move(g.x + 20, g.y + g.height / 2);
  await again.win.mouse.down();
  await again.win.mouse.move(target.x + 40, target.y + 2, { steps: 10 });
  await again.win.mouse.up();
  await expect(floating2).toHaveCount(0);
  // Dropped on the top half of Layers: History is now first in the dock.
  await expect(dock2.locator(':scope > section').first()).toHaveAttribute('aria-labelledby', 'panel-history');
  await again.close();
});
