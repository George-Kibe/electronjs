/**
 * The performance requirements of docs/01 §5 and docs/07 §6, as numbers. `gpu` marks what depends on a real GPU:
 * CI draws with SwiftShader, so there these are recorded but do not count. `ci` is the limit on GitHub's Linux
 * machines where they are too slow for the requirement, or nearly: about one and a half times what the slowest took, so
 * that a change for the worse shows.
 */
export type Budget = {
  requirement: string;
  what: string;
  max: number;
  ci?: number;
  unit: 'ms' | 'MB';
  gpu?: boolean;
};

export const BUDGETS = {
  'open-jpeg': {
    requirement: 'NFR-PERF-01',
    what: 'Open a 24 MP JPEG until it is on screen',
    max: 1500,
    ci: 1800,
    unit: 'ms',
  },
  'open-psd': {
    requirement: 'NFR-PERF-01',
    what: 'Open a 50-layer 4K PSD until it is on screen',
    max: 5000,
    ci: 11_000,
    unit: 'ms',
  },
  brush: {
    requirement: 'NFR-PERF-02',
    what: 'Brush latency, 200 px on 6000×4000, p95',
    max: 16,
    unit: 'ms',
    gpu: true,
  },
  'pan-fit': {
    requirement: 'NFR-PERF-03',
    what: 'Pan 24 MP × 20 layers, whole image in view, frame time p95',
    max: 16.7,
    unit: 'ms',
    gpu: true,
  },
  'pan-100': {
    requirement: 'NFR-PERF-03',
    what: 'Pan 24 MP × 20 layers at 100 %, frame time p95',
    max: 16.7,
    unit: 'ms',
    gpu: true,
  },
  zoom: {
    requirement: 'NFR-PERF-03',
    what: 'Zoom 24 MP × 20 layers in and out, frame time p95',
    max: 16.7,
    unit: 'ms',
    gpu: true,
  },
  adjust: {
    requirement: 'NFR-PERF-04',
    what: 'Adjustment slider preview on 24 MP, p95 (30 fps)',
    max: 33.3,
    unit: 'ms',
    gpu: true,
  },
  blur: {
    requirement: 'NFR-PERF-05',
    what: 'Gaussian blur, radius 50, on a 24 MP layer',
    max: 1000,
    ci: 2500,
    unit: 'ms',
  },
  'ai-webgpu': {
    requirement: 'NFR-PERF-06',
    what: 'Remove the background of a 12 MP photo, WebGPU',
    max: 4000,
    unit: 'ms',
    gpu: true,
  },
  'ai-wasm': {
    requirement: 'NFR-PERF-06',
    what: 'Remove the background of a 12 MP photo, WebAssembly',
    max: 15_000,
    ci: 19_000,
    unit: 'ms',
  },
  'cold-start': {
    requirement: 'NFR-PERF-07',
    what: 'Cold start to the welcome screen',
    max: 2000,
    unit: 'ms',
  },
  // Where the system's file cache cannot be emptied. Within the limit it proves nothing about a cold start.
  'warm-start': {
    requirement: 'NFR-PERF-07',
    what: 'Start to the welcome screen, files in the system cache',
    max: 2000,
    unit: 'ms',
  },
  save: {
    requirement: 'docs/07 §6',
    what: 'Save a 24 MP, 10-layer .iep',
    max: 3000,
    ci: 100_000,
    unit: 'ms',
  },
  'memory-document': {
    requirement: 'NFR-MEM-01',
    what: '24 MP × 20 full layers + 100 history steps',
    max: 4096,
    ci: 4600, // the textures are in it, as there is no GPU
    unit: 'MB',
  },
  'memory-idle': {
    requirement: 'NFR-MEM-02',
    what: 'No document open',
    max: 250,
    unit: 'MB',
  },
} satisfies Record<string, Budget>;

export type BudgetId = keyof typeof BUDGETS;
