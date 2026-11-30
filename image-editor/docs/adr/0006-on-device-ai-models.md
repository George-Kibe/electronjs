# ADR-0006: On-device AI with onnxruntime-web and permissively licensed models

- **Status:** Accepted (2026-11-28, at the start of M4; requirements Q2 decided by the maintainer).
- **Date:** 2026-09-27
- **Related requirements:** FR-AI-01..05, FR-SEL-08, FR-BAT-05, NFR-PERF-06

## Context

We want background removal and "Select subject" that are private, offline and free to run. The model
license must allow commercial redistribution, because the app is MIT and may be sold or used commercially.

## Options considered

**Runtime**
1. **onnxruntime-web in a renderer worker (chosen):** WebGPU execution provider with a WASM (SIMD + threads)
   fallback. No native module. The same code works on all OSes. Needs cross-origin isolation for threads
   (provided by the `app://` COOP/COEP headers).
2. onnxruntime-node in a utilityProcess: faster on CPU (with DirectML/CoreML execution providers), but it
   adds large native binaries per platform. Keep it as a fallback if WebGPU/WASM performance misses the targets.
3. Cloud API: rejected (privacy, cost, offline).

**Model candidates (license gate: MIT / Apache-2.0 / BSD only)**

| Model | License | Notes |
| --- | --- | --- |
| BiRefNet (lite variants) | MIT | High-quality dichotomous segmentation. Larger model. |
| IS-Net (DIS) | Apache-2.0 | Good general-purpose results |
| U²-Net / U²-Netp | Apache-2.0 | Small (u2netp is only a few MB), lower quality. A good fallback/"fast" option. |
| MODNet | Apache-2.0 | Portrait-specialised matting |
| ~~RMBG-1.4 / RMBG-2.0~~ | ~~CC BY-NC / non-commercial~~ | **Excluded** (non-commercial license) |

## Decision (proposed)

onnxruntime-web in an AI worker. Primary model: a BiRefNet-lite variant (MIT), exported to ONNX, fp16
where WebGPU supports it. Fast/fallback model: U²-Netp. Both are downloaded on demand from a URL we
control (a GitHub Release asset), with their SHA-256 and license pinned in `models.json`.

## Decision (accepted, 2026-11-28)

As proposed, with one change to where the files come from:

- **Models (amended below: IS-Net replaced BiRefNet lite):** BiRefNet lite (MIT) is the main model, as onnx-community's fp16 ONNX export
  (`onnx-community/BiRefNet_lite-ONNX` at commit `de15b22`, 114.5 MB); U²-Net small (u2netp, Apache-2.0,
  4.6 MB) is the fast one (`BritishWerewolf/U-2-Netp` at commit `7112208`, byte-identical to the
  `u2netp.onnx` rembg ships).
- **Source:** the upstream Hugging Face files, pinned to a commit, instead of a release asset we host.
  Each entry in `shared/models.ts` (the `models.json` of the proposal) has its URL, SHA-256, size,
  license and source; main downloads nothing else, and a file that is not exactly those bytes is
  deleted. If an upstream file disappears, the fallback is to host the same bytes ourselves (same hash).
- Benchmarks on the fixture set (T-AI-01, NFR-PERF-06) come with the AI worker (M4 slice 1b).

## Amendment (2026-11-29, M4 slice 1b; decided by the maintainer): IS-Net replaces BiRefNet lite

Measured with onnxruntime-web 1.31, BiRefNet lite cannot run in the app on common hardware:

- On WebAssembly it fails with `bad_alloc` at 1024² (fp16 and fp32 exports alike): 32-bit WebAssembly
  addresses at most 4 GB.
- On WebGPU (the development laptop's Intel Iris Xe) one of its operations needs 17 storage buffers in a
  shader, where the adapter allows 16, a common limit; ORT's older JS WebGPU provider falls back to the
  CPU for unsupported kernels and runs out of WebAssembly memory instead. Lower graph-optimisation levels
  do not help.

So the high-quality model is **IS-Net general use** (xuebinqin/DIS, Apache-2.0), rembg's
`isnet-general-use.onnx` (178.6 MB), from `BritishWerewolf/IS-Net` at commit `9783722` (byte-identical
to rembg's). It runs on WebGPU and on WebAssembly. On the fixtures (T-AI-01, references made with
BiRefNet lite offline) it scores IoU 0.95–0.99, U²-Net small 0.93–0.99. On a 12 MP photo in the app
(NFR-PERF-06: WebGPU < 4 s, WASM < 15 s): IS-Net 2.4–2.5 s on WebGPU after a 4.3 s first run that loads
the model, 5.1–6.2 s on WebAssembly with 4 threads; U²-Net small 1.6–2.5 s and 2.3 s.

The worker uses WebGPU on Windows and macOS when the device offers it, and WebAssembly otherwise; when
WebGPU fails mid-run (a lost device, a shader over the device's limits) it loads the model on WebAssembly
and runs it again. On Linux it always uses WebAssembly: Chromium does not enable WebGPU there by default,
and on the development laptop (Intel Iris Xe, Mesa) the device was lost on some runs and returned a wrong
mask on others, which no fallback can catch. The WebGPU timings above are from that laptop before this
was decided; Windows and macOS CI check the result's pixels end to end.
BiRefNet could return if a runtime that can run it on ordinary hardware appears (or through option 2,
onnxruntime-node in a utility process).

## Consequences

- The first-use download is tens to hundreds of MB. We show the size and ask for consent. An offline
  installer variant is also available.
- Quality and speed must be benchmarked in M4 on the fixture set (T-AI-01) before we commit.
- CI enforces the model license allowlist.

## Amendment (2026-11-30, M4 slice 6b): the offline installer (docs/01 Q3)

An offline installer variant carries both registry models (IS-Net, U²-Net small) as `resources/models`,
named as the app installs them. On first start main copies each into `<userData>/models` and checks it like
a download (size and SHA-256), once: a model the user removes is not copied again. The regular installers
are unchanged (download on first use from the pinned URLs). See docs/08 §2.
