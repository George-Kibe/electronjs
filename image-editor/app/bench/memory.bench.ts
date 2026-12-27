import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { appRoot, docCanvas, launch } from '../e2e/app';
import { memoryOf } from './processes';
import { drawnInSoftware, expectHistory, maximize, open, photo, record, workFolder } from './support';

const dir = workFolder();
// The profile holds the history's scratch file. The temp folder may itself be memory, so it goes next to the app.
const profile = workFolder(join(appRoot, 'test-results'));

test('memory: 24 MP, 20 full layers, 100 history steps (NFR-MEM-01)', async () => {
  const picture = join(dir, '24mp.jpg');
  await photo(picture, 6000, 4000);
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ performance: { memoryBudgetMB: 4096 } }));
  const { app, win, close } = await launch([], profile);
  await maximize(app, win);
  await open(app, win, picture);
  // A frame of 20 layers would take more than a second. In a small window, and with fewer frames for each stroke, it is
  // quick enough, and the document and its history are the same.
  const software = await drawnInSoftware(win);
  if (software) {
    test.slow();
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]!;
      w.unmaximize();
      w.setSize(...(w.getMinimumSize() as [number, number]));
    });
  }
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
    await win.mouse.move(box.x + box.width * 0.7, y + 40, { steps: software ? 2 : 12 });
    await win.mouse.up();
    await expectHistory(win, ++steps);
  }
  await expect(win.locator('footer')).not.toContainText('writing history', { timeout: 60_000 });
  const memory = await memoryOf(app);
  const footer = await win.locator('footer').innerText();
  await close();
  record(
    'memory-document',
    memory.value,
    `${memory.detail}; ${/[^\n]*history on disk/.exec(footer)?.[0] ?? 'no history on disk'}`,
    memory.own,
  );
});
