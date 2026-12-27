import type { ElectronApplication } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chromium } from '@playwright/test';
import { freePort, newProfile, packagedExecutable } from '../e2e/app';

/** The packaged app, started as a user would: Playwright's launcher holds the start back and its debugger costs memory. */
export async function startApp(): Promise<{ child: ChildProcess; started: number; port: number }> {
  const port = await freePort();
  const args = [`--remote-debugging-port=${port}`, `--user-data-dir=${newProfile()}`];
  const env = { ...process.env, E2E_FAKE_UPDATE: 'none' };
  const started = Date.now();
  return { child: spawn(packagedExecutable(), args, { env, stdio: 'ignore' }), started, port };
}

export async function stopApp(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return; // it ended by itself
  const exited = once(child, 'exit');
  child.kill();
  await exited;
}

/** When the window had painted its largest part, the welcome screen, in milliseconds since 1970. */
export async function shownAt(port: number): Promise<number> {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const page = browser
    .contexts()
    .flatMap((c) => c.pages())
    .find((p) => p.url().startsWith('app:'))!;
  await page.getByRole('button', { name: /Open/ }).first().waitFor();
  const at = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        new PerformanceObserver((list) =>
          resolve(performance.timeOrigin + list.getEntries().at(-1)!.startTime),
        ).observe({ type: 'largest-contentful-paint', buffered: true });
      }),
  );
  await browser.close(); // disconnects, the app runs on
  return at;
}

/** Makes the system forget the app's files, as after a restart. Only Linux lets anyone do this. */
export function forgetFiles(): boolean {
  if (process.platform !== 'linux') return false;
  const folder = dirname(packagedExecutable());
  // The small ones are thousands, hardly read at the start, and hold next to nothing.
  const files = readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .map((name) => join(folder, name))
    .filter((file) => statSync(file).isFile() && statSync(file).size > 65_536);
  execFileSync('sync', files); // what is not on the disk yet cannot be dropped
  for (const file of files) execFileSync('dd', [`if=${file}`, 'iflag=nocache', 'count=0', 'status=none']);
  return true;
}

/** A process and everything it started. */
function family(pid: number): number[] {
  const parents = new Map<number, number>();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      // "pid (name) state parent …": the name may hold spaces and brackets.
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      parents.set(Number(name), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
    } catch {
      // It has ended since.
    }
  }
  const all = [pid];
  for (const parent of all) for (const [child, of] of parents) if (of === parent) all.push(child);
  return all;
}

const KIB = { B: 1 / 1024, KiB: 1, MiB: 1024 } as const;

/** What a process holds in GPU memory, in KiB: the kernel's count for each of its open GPU connections. */
function gpuMemory(pid: number): number {
  const clients = new Map<string, number>();
  for (const fd of readdirSync(`/proc/${pid}/fdinfo`)) {
    let info: string;
    try {
      info = readFileSync(`/proc/${pid}/fdinfo/${fd}`, 'utf8');
    } catch {
      continue; // closed since
    }
    const client = /^drm-client-id:\s*(\d+)/m.exec(info)?.[1];
    if (!client) continue;
    let sum = 0;
    // What the driver keeps for reuse (purgeable) goes when anyone needs it.
    for (const [, kind, value, unit] of info.matchAll(/^drm-(resident|purgeable)-\S+:\s*(\d+) ?(KiB|MiB)?/gm))
      sum += (kind === 'resident' ? 1 : -1) * Number(value) * KIB[(unit as 'KiB' | undefined) ?? 'B'];
    clients.set(client, sum);
  }
  return [...clients.values()].reduce((a, b) => a + b, 0);
}

/** `own`: only what the app holds itself, as the budgets count it. */
export type Memory = { value: number; detail: string; own: boolean };

/**
 * Memory of a process and everything it started, in MB, as a system monitor counts it: what the system cannot get
 * back without swapping. The program's own files in memory and the GPU's buffers are in the detail.
 */
export function linuxMemory(pid: number): Memory {
  let own = 0;
  let files = 0;
  let gpu = 0;
  const pids = family(pid);
  for (const p of pids) {
    // Pss: a page that three processes share counts a third for each.
    const usage = readFileSync(`/proc/${p}/smaps_rollup`, 'utf8');
    const pss = (kind: string) => Number(new RegExp(`^Pss_${kind}:\\s+(\\d+)`, 'm').exec(usage)?.[1] ?? 0);
    own += pss('Anon') + pss('Shmem');
    files += pss('File');
    gpu += gpuMemory(p);
  }
  const mb = (kib: number) => (kib * 1024) / 1e6;
  return {
    value: mb(own),
    detail: `${pids.length} processes; besides, ${mb(files).toFixed(0)} MB of program files and ${mb(gpu).toFixed(0)} MB on the GPU`,
    own: true,
  };
}

/** The same for an app Playwright runs, on every system. */
export async function memoryOf(app: ElectronApplication): Promise<Memory> {
  if (existsSync('/proc/self/smaps_rollup')) return linuxMemory(app.process().pid!);
  const metrics = await app.evaluate(({ app }) =>
    app.getAppMetrics().map(({ memory }) => ({
      own: memory.privateBytes,
      resident: memory.workingSetSize,
    })),
  );
  const own = metrics.every((m) => m.own !== undefined);
  const kib = metrics.reduce((sum, m) => sum + (own ? m.own! : m.resident), 0);
  return {
    value: (kib * 1024) / 1e6,
    detail: `${metrics.length} processes, ${own ? 'private memory' : 'resident: too much, with program files, and shared pages counted in each'}`,
    own,
  };
}
