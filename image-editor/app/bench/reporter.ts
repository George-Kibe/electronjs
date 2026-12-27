import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { BUDGETS, type Budget, type BudgetId } from './budgets';

type Measured = { id: BudgetId; value: number; detail: string; counts: boolean };

/** Compares what the benchmarks recorded with the budgets: a table, and bench-results/<system>.json. */
export default class BenchReporter implements Reporter {
  private readonly measured: Measured[] = [];

  onTestEnd(_test: TestCase, result: TestResult): void {
    for (const { type, description } of result.annotations)
      if (type.startsWith('bench:'))
        this.measured.push({ id: type.slice(6) as BudgetId, ...JSON.parse(description!) } as Measured);
  }

  onEnd(result: FullResult): Promise<{ status: FullResult['status'] }> {
    // Software drawing says nothing about a real GPU, so there the budgets that need one do not count.
    const software = this.measured.some((m) => /swiftshader|llvmpipe/i.test(m.detail));
    const rows = this.measured.map((m) => {
      const budget: Budget = BUDGETS[m.id];
      const verdict = !m.counts
        ? '–'
        : m.value <= budget.max
          ? 'ok'
          : budget.gpu && software
            ? 'no GPU'
            : 'OVER';
      return { ...m, ...budget, verdict };
    });
    console.log('');
    for (const r of rows) {
      const value = r.value < 100 ? r.value.toFixed(1) : r.value.toFixed(0);
      console.log(
        `${r.verdict.padEnd(6)} ${value.padStart(7)} ${r.unit}  of ${String(r.max).padStart(6)}  ${r.requirement.padEnd(12)} ${r.what}  (${r.detail})`,
      );
    }
    const over = rows.some((r) => r.verdict === 'OVER');
    mkdirSync('bench-results', { recursive: true });
    const file = join('bench-results', `${process.platform}-${process.arch}.json`);
    const system = {
      date: new Date().toISOString(),
      commit: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(),
      system: `${process.platform} ${release()} ${process.arch}`,
      processor: `${cpus()[0]?.model.trim()} × ${cpus().length}`,
      memoryGB: Math.round(totalmem() / 1024 ** 3),
    };
    if (rows.length) writeFileSync(file, `${JSON.stringify({ ...system, results: rows }, null, 2)}\n`);
    return Promise.resolve({ status: result.status === 'passed' && over ? 'failed' : result.status });
  }
}
