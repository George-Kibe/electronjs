import { z } from 'zod';

/**
 * On-device AI models (FR-AI-03..05, ADR-0006): what the app may download, from where, and how to check it.
 * Each URL is pinned to an upstream commit and each file to its SHA-256 and size, so a download is either
 * exactly these bytes or rejected. Only permissive licenses that allow commercial use (FR-AI-05); the test
 * next to this file enforces the allowlist.
 */
export const MODEL_LICENSES = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause'] as const;

export const ModelId = z.enum(['birefnet-lite', 'u2netp']);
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
  /** Input: a square of `size` px (the image is resized to it), normalised by mean / std per channel. */
  input: { size: number; mean: [number, number, number]; std: [number, number, number] };
};

export const MODELS: readonly ModelInfo[] = [
  {
    id: 'birefnet-lite',
    name: 'BiRefNet lite',
    description: 'Best edges (hair, fur, fine detail). Slower, a larger download.',
    // onnx-community's ONNX export (fp16) of ZhengPeng7/BiRefNet_lite (MIT), at commit de15b22.
    url: 'https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model_fp16.onnx',
    sha256: 'd39b897ceb16ae654c1731f3dba0cf9b368d9cae74b5a57459b455cc8bfec402',
    bytes: 114_538_221,
    license: 'MIT',
    source: 'https://huggingface.co/ZhengPeng7/BiRefNet_lite',
    input: { size: 1024, mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] },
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
    input: { size: 320, mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] },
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
