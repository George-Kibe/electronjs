import { test } from '@playwright/test';
import { launch } from '../e2e/app';
import { forgetFiles, linuxMemory, memoryOf, shownAt, startApp, stopApp, type Memory } from './processes';
import { median, record } from './support';

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

test('cold start and idle memory (NFR-PERF-07, NFR-MEM-02)', async () => {
  let idle: Memory | null = null;
  /** Starts the app and says how long it took until the welcome screen was there. */
  const start = async (measureMemory = false) => {
    const { child, started, port } = await startApp();
    let time: number;
    try {
      await wait(4000); // connecting earlier would take time from the start itself
      if (measureMemory && process.platform === 'linux') {
        await wait(4000); // what starts when the app is idle has started
        idle = linuxMemory(child.pid!);
      }
      time = (await shownAt(port)) - started;
    } finally {
      await stopApp(child);
    }
    return time;
  };

  const cached: number[] = [];
  const fresh: number[] = [];
  await start(); // the very first one also checks the files
  for (let i = 0; i < 3; i++) {
    if (forgetFiles()) fresh.push(await start());
    cached.push(await start(i === 2));
  }
  const list = (times: number[]) => times.map((t) => t.toFixed(0)).join(', ');
  if (fresh.length)
    record(
      'cold-start',
      median(fresh),
      `files read from disk: ${list(fresh)}; from the cache: ${list(cached)}`,
    );
  else record('cold-start', median(cached), `files in the system's cache: ${list(cached)}`);

  if (!idle) {
    const { app, close } = await launch();
    await wait(5000);
    idle = await memoryOf(app);
    await close();
  }
  record('memory-idle', idle.value, idle.detail);
});
