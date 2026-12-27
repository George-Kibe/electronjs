import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { appRoot, docCanvas, launch } from '../e2e/app';
import { memoryOf } from './processes';
import { expectHistory, maximize, open, photo, record, workFolder } from './support';

const dir = workFolder();

test('memory: 24 MP, 20 full layers, 100 history steps (NFR-MEM-01)', async () => {
  const picture = join(dir, '24mp.jpg');
  await photo(picture, 6000, 4000);
  // The profile holds the history's scratch file. The temp folder may itself be memory, so it goes next to the app.
  mkdirSync(join(appRoot, 'test-results'), { recursive: true });
  const profile = mkdtempSync(join(appRoot, 'test-results', 'profile-'));
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ performance: { memoryBudgetMB: 4096 } }));
  const { app, win, close } = await launch([], profile);
  await maximize(app, win);
  await open(app, win, picture);
  let steps = 1;
  const press = async (key: string) => {
    await win.keyboard.press(key);
    await expectHistory(win, ++steps, 60_000);
  };
  for (let layers = 2; layers <= 20; layers++) {
    await press('ControlOrMeta+j');
    await press('ControlOrMeta+i');
  }
  // Then as in real work: mostly strokes, and now and then a change to a whole layer.
  await win.keyboard.press('b');
  const box = (await docCanvas(win).boundingBox())!;
  for (let i = 0; steps < 101; i++) {
    if (i % 6 === 5) {
      await press('ControlOrMeta+i');
      continue;
    }
    const y = box.y + box.height * (0.2 + 0.6 * ((i * 0.37) % 1));
    await win.mouse.move(box.x + box.width * 0.3, y);
    await win.mouse.down();
    await win.mouse.move(box.x + box.width * 0.7, y + 40, { steps: 12 });
    await win.mouse.up();
    await expectHistory(win, ++steps);
  }
  await expect(win.locator('footer')).not.toContainText('writing history', { timeout: 60_000 });
  const memory = await memoryOf(app);
  const footer = await win.locator('footer').innerText();
  await close();
  rmSync(profile, { recursive: true, force: true });
  record(
    'memory-document',
    memory.value,
    `${memory.detail}; ${/[^\n]*history on disk/.exec(footer)?.[0] ?? 'no history on disk'}`,
  );
});
