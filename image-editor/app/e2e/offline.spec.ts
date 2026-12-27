import { expect, test } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { docCanvas, launch, paintLine, stubSaveDialog, target } from './app';

const dir = mkdtempSync(join(tmpdir(), 'ie-e2e-offline-'));
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

/**
 * Everything Chromium's network log names: addresses of requests, hosts looked up and sockets opened, by any part of
 * the app or of Chromium itself. Read as text, since the log has no end if the app was closed too fast.
 */
function contacts(log: string): string[] {
  const events = log.slice(log.indexOf('"events"'));
  const found = [
    ...events.matchAll(/"url":"((?:https?|wss?|ftp):[^"]*)"/g),
    ...events.matchAll(/"(?:host|hostname|address|remote_address)":"([^"]+)"/g),
  ].map((m) => m[1]!);
  return [...new Set(found)];
}

/**
 * What Chromium does by itself where the system is set to detect a proxy, as Windows is by default: it asks the local
 * network for a computer called "wpad". Before looking up any name it also checks for an IPv6 route, with a socket to
 * this address over which nothing is sent.
 */
const PROXY_DETECTION = ['wpad', 'wpad:80', '[2001:4860:4860::8888]:443'];

test(`[${target}] opening, editing, saving and exporting contact nobody (NFR-SEC-02)`, async () => {
  const log = join(dir, 'net-log.json');
  const photo = join(dir, 'photo.png');
  await sharp({ create: { width: 300, height: 200, channels: 3, background: '#808080' } })
    .png()
    .toFile(photo);
  const { app, win, close } = await launch([`--log-net-log=${log}`, photo]);
  await expect(win.locator('footer')).toContainText('300 × 200 px');
  const box = (await docCanvas(win).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await win.keyboard.press('b');
  await paintLine(win, [x - 50, y], [x + 50, y]);
  await expect(win.getByRole('list', { name: 'History' })).toContainText('Brush');

  const project = join(dir, 'photo.iep');
  await stubSaveDialog(app, project);
  await win.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => existsSync(project)).toBe(true);
  await stubSaveDialog(app, join(dir, 'exported.png'));
  await win.keyboard.press('ControlOrMeta+Alt+Shift+Quote'); // Quick Export as PNG
  await expect(win.getByRole('status').filter({ hasText: 'Exported exported.png' })).toBeVisible({
    timeout: 20_000,
  });

  // One request to this computer (nothing listens there) proves that the log would show the others.
  const control = 'http://127.0.0.1:9/control';
  await app.evaluate(({ net }, url) => net.fetch(url).then(String, String), control);
  await close();
  // Only what came before it counts.
  const [before, after] = readFileSync(log, 'utf8').split(control, 2);
  expect(after, 'the control request is in the log').toBeDefined();
  expect(contacts(before!).filter((c) => !PROXY_DETECTION.includes(c))).toEqual([]);
});
