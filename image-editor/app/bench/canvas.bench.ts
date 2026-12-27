import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { docCanvas, launch, newProfile, zoomField } from '../e2e/app';
import {
  clearTimed,
  drawnInSoftware,
  expectHistory,
  framesOf,
  framesOfSlider,
  gpuOf,
  maximize,
  median,
  menu,
  open,
  percentile,
  photo,
  record,
  timed,
  workFolder,
} from './support';

/** Says how even the frames were, and what drew them. */
async function describer(win: Page, size: string): Promise<(frames: number[]) => string> {
  const where = `canvas ${size}, ${await gpuOf(win)}`;
  return (frames) => {
    const late = (frames.filter((f) => f > 17.5).length / frames.length) * 100;
    return `median ${median(frames).toFixed(1)}, longest ${Math.max(...frames).toFixed(0)}, ${late.toFixed(0)} % of ${frames.length} frames late, ${where}`;
  };
}

const dir = workFolder();
const picture = join(dir, '24mp.jpg');
test.beforeAll(() => photo(picture, 6000, 4000));

/** Starts the app without autosave: writing a document of this size would take time from the frames. */
function start() {
  const profile = newProfile();
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ files: { autosaveMinutes: 0 } }));
  return launch([], profile);
}

test('pan and zoom: 24 MP, 20 full layers (NFR-PERF-03)', async () => {
  const { app, win, close } = await start();
  const size = await maximize(app, win);
  await open(app, win, picture);
  if (await drawnInSoftware(win)) test.slow(); // up to two seconds for a frame
  // Every layer has pixels of its own: a copy shares its tiles with the original until it changes.
  for (let layers = 2; layers <= 20; layers++) {
    await win.keyboard.press('ControlOrMeta+j');
    await win.keyboard.press('ControlOrMeta+i');
    await expectHistory(win, 2 * layers - 1);
  }
  const describe = await describer(win, size);
  await framesOf(win, 'pan', 500); // everything is on the GPU before it counts
  const fit = await framesOf(win, 'pan', 3000);
  record('pan-fit', percentile(fit, 0.95), describe(fit));
  const zoom = await framesOf(win, 'zoom', 4000);
  record('zoom', percentile(zoom, 0.95), describe(zoom));
  await zoomField(win).fill('100');
  await zoomField(win).press('Enter');
  await framesOf(win, 'pan', 500);
  const full = await framesOf(win, 'sweep', 8000);
  record('pan-100', percentile(full, 0.95), describe(full));
  await close();
});

test('adjustment layer: its slider on 24 MP (NFR-PERF-04)', async () => {
  const { app, win, close } = await start();
  const size = await maximize(app, win);
  await open(app, win, picture);
  await menu(app, 'Layer', 'New Adjustment Layer', 'Hue/Saturation');
  const slider = win
    .getByRole('region', { name: 'Hue/Saturation properties' })
    .getByRole('slider', { name: 'Hue' });
  await framesOfSlider(slider, 500);
  const frames = await framesOfSlider(slider, 3000);
  record('adjust', percentile(frames, 0.95), (await describer(win, size))(frames));
  await close();
});

test('brush: 200 px on 6000×4000 (NFR-PERF-02)', async () => {
  const { app, win, close } = await start();
  const size = await maximize(app, win);
  await open(app, win, picture);
  await win.keyboard.press('b');
  await win.getByRole('toolbar', { name: 'Tool options' }).getByRole('slider', { name: 'Size' }).fill('200');
  const box = (await docCanvas(win).boundingBox())!;
  const at = (t: number): [number, number] => [
    box.x + box.width * (0.5 + 0.3 * Math.cos(t)),
    box.y + box.height * (0.5 + 0.3 * Math.sin(t * 2)),
  ];
  for (let stroke = 0; stroke < 4; stroke++) {
    await win.mouse.move(...at(stroke));
    await win.mouse.down();
    for (let i = 1; i <= 120; i++) await win.mouse.move(...at(stroke + i / 60));
    await win.mouse.up();
    if (stroke === 0) await clearTimed(win, 'brush-latency'); // the first stroke compiles and allocates
  }
  const latency = await timed(win, 'brush-latency');
  expect(latency.length).toBeGreaterThan(100);
  record(
    'brush',
    percentile(latency, 0.95),
    `median ${median(latency).toFixed(1)} over ${latency.length} moves, canvas ${size}, ${await gpuOf(win)}`,
  );
  await close();
});
