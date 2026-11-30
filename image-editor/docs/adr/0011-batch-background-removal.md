# ADR-0011: Batch background removal runs the model in the Batch window

- **Status:** Proposed (implemented in M4 slice 6a; for the maintainer to review)
- **Date:** 2026-11-30
- **Deciders:** maintainer (to confirm), Claude Code (author)
- **Related requirements:** FR-BAT-05, FR-AI-01, FR-AI-04, NFR-PERF-06; ADR-0006, ADR-0008

## Context

A batch runs in codec-host (sharp in a utilityProcess, ADR-0008), which decodes every untrusted input. The
background-removal models run in the renderer's AI worker with onnxruntime-web (WebGPU, else WebAssembly,
ADR-0006). docs/02 §7.3 planned the AI step "in the Batch window's AI worker, per image, between the decode
and encode steps", but not how the two processes talk.

## Options considered

1. **onnxruntime-node in codec-host.** One process does it all. A native dependency (~60 MB per platform),
   a second ONNX runtime to keep in step with the editor's, and model inference in the process that parses
   untrusted files.
2. **Send the decoded image to the renderer.** Full-size RGBA over IPC (96 MB for 24 MP), and the renderer
   samples it down as the editor does.
3. **codec-host sizes the image to the model's input; the Batch window's AI worker runs the model (chosen).**
   Only the model's square input (IS-Net 1024² RGB = 3 MB, U²-Net small 320² = 0.3 MB) and its mask (1 MB
   at most) cross; the renderer never decodes a file.

## Decision

At a Remove Background step codec-host materialises the image, resizes it to the model's input square
(stretched, RGB, cubic) and posts `{ segment: { id, model, size, rgb } }` on the batch MessagePort. Main
checks the model and the sizes, and sends `batch.segment` (with the batch id) to the window that started the
run. That window's AI worker runs the model (`segmentRgb`: the editor's normalisation and probability
stretch) and the window answers with `batch.segmented { batchId, id, mask }`, validated with zod; main
accepts it only from that window and only for a request it is waiting for, with a mask of the asked size.
codec-host scales the mask to the image (cubic) and multiplies it into the alpha, then the chain goes on.

The output keeps transparency: an input whose format has none (JPEG) becomes PNG unless the chain converts
to WebP or AVIF; a Convert to JPEG after Remove Background is refused before the run. A model that is not
installed is offered for download in the Batch window first (FR-AI-04). Cancelling, or closing the Batch
window, rejects every request still waiting, so codec-host never hangs.

## Consequences

- Positive: no new dependency; one ONNX runtime and one pre/post-processing for the editor and the batch;
  untrusted decoding stays in codec-host; masks follow the editor's within resampling differences.
- Negative / trade-offs: the Batch window must stay open (it already must: closing it stops the run). The
  input is resized by sharp (cubic) rather than the editor's box filter, so a batch mask can differ slightly
  from Layer › Remove Background on the same photo. Segmentation is serial (one AI worker per window), so
  concurrency helps only the other steps.
- Follow-ups: the offline installer with the models bundled (Q3, slice 6b); a progress hint per image
  while the model runs.
