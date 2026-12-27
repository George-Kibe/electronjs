import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** An empty folder for a test's files or a profile. It is removed when the whole run is over. */
export function tempFolder(name: string): string {
  // realpath: on macOS the temp folder is behind a symlink (/var → /private/var), and Electron reports
  // the resolved path.
  return realpathSync(mkdtempSync(join(process.env['E2E_TEMP'] ?? tmpdir(), `${name}-`)));
}

/** Playwright's `globalSetup`: one folder for everything `tempFolder` makes in this run, and its removal. */
export default function setup(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'ie-run-'));
  process.env['E2E_TEMP'] = dir; // the test processes get it from here
  return () => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      console.warn(`Could not remove ${dir}:`, err); // a file still in use, on Windows: no reason to fail the run
    }
  };
}
