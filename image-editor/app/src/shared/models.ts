import { z } from 'zod';

/**
 * On-device AI models (FR-AI-03..05, ADR-0006): what the app may download, from where, and how to check it.
 * Each URL is pinned to an upstream commit and each file to its SHA-256 and size, so a download is either
 * exactly these bytes or rejected. Only permissive licenses that allow commercial use (FR-AI-05); the test
 * next to this file enforces the allowlist.
 */
export const MODEL_LICENSES = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause'] as const;

export const ModelId = z.enum(['isnet', 'u2netp']);
export type ModelId = z.infer<typeof ModelId>;

export type ModelInfo = {
  id: ModelId;
  name: string;
  /** What it is good for, for the download prompt and Preferences. */
  description: string;
  url: string;
  sha256: string;
  bytes: number;
  license: (typeof MODEL_LICENSES)[number];
  /** Where the weights come from (model card), for the notice. */
  source: string;
  /**
   * Input: a square of `size` px (the image is stretched to it), divided by 255 or by the image's brightest
   * value (`scale: 'max'`, U²-Net), then normalised by mean / std per channel.
   */
  input: {
    size: number;
    scale: 'unit' | 'max';
    mean: [number, number, number];
    std: [number, number, number];
  };
  /** Its first output: logits (a sigmoid makes them probabilities) or probabilities already. */
  output: 'logits' | 'probability';
};

export const MODELS: readonly ModelInfo[] = [
  {
    id: 'isnet',
    name: 'IS-Net',
    description: 'Best edges (hair, fur, fine detail). Slower, a larger download.',
    // IS-Net general use (xuebinqin/DIS, Apache-2.0); this file is byte-identical to rembg's
    // isnet-general-use.onnx. Replaced BiRefNet lite, which cannot run here (ADR-0006, M4 slice 1b).
    url: 'https://huggingface.co/BritishWerewolf/IS-Net/resolve/9783722d9f964c0286a411e7e8e6fede947d5a53/onnx/model.onnx',
    sha256: '60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a',
    bytes: 178_648_008,
    license: 'Apache-2.0',
    source: 'https://github.com/xuebinqin/DIS',
    input: { size: 1024, scale: 'max', mean: [0.5, 0.5, 0.5], std: [1, 1, 1] },
    output: 'probability',
  },
  {
    id: 'u2netp',
    name: 'U²-Net small',
    description: 'Fast and small. Softer, less exact edges.',
    // U²-Netp (xuebinqin/U-2-Net, Apache-2.0); this file is byte-identical to rembg's u2netp.onnx.
    url: 'https://huggingface.co/BritishWerewolf/U-2-Netp/resolve/7112208dbac3a3642496c8d54e2f0f9bb3dc1dc8/onnx/model.onnx',
    sha256: '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8',
    bytes: 4_574_861,
    license: 'Apache-2.0',
    source: 'https://github.com/xuebinqin/U-2-Net',
    input: { size: 320, scale: 'max', mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] },
    output: 'probability',
  },
];

export const modelInfo = (id: ModelId): ModelInfo => MODELS.find((m) => m.id === id)!;

/** A model's state on this machine. */
export const ModelStatus = z.object({
  id: ModelId,
  installed: z.boolean(),
  /** While it downloads: bytes received so far. */
  downloading: z.object({ received: z.number().nonnegative(), total: z.number().positive() }).nullable(),
});
export type ModelStatus = z.infer<typeof ModelStatus>;
