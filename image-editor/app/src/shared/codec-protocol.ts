import type { ExportOptions } from './export-options';
import type { BatchRun } from './batch';
import type { CodecErrorCode } from './schemas';

/**
 * Messages on the MessagePort between the codec host (sharp) and the renderer (docs/04 §1.1).
 * Main binds the file path when it creates the port pair; the renderer never sends paths.
 */
export type DecodedHeader = {
  type: 'decoded-header';
  width: number;
  height: number;
  /** Bytes that will follow in 'chunk' messages: width * height * 4 (straight RGBA8, sRGB). */
  byteLength: number;
  /** Name/description of the source ICC profile converted to sRGB, if any. */
  sourceProfile: string | null;
  /** Raw EXIF block, carried opaquely so export can apply the metadata policy (FR-DOC-09). */
  exif: Uint8Array | null;
};

export type CodecToRenderer =
  | DecodedHeader
  | { type: 'chunk'; offset: number; data: Uint8Array }
  | { type: 'done' }
  | { type: 'error'; code: CodecErrorCode; message: string };

/**
 * Encode requests travel renderer → codec host over the brokered port: one 'encode-start', then 'chunk'
 * messages with straight RGBA8 rows, then 'encode-end'. The reply is 'encoded' or 'error'.
 */
export type RendererToCodec =
  | { type: 'encode-start'; width: number; height: number; options: ExportOptions; exif: Uint8Array | null }
  | { type: 'chunk'; offset: number; data: Uint8Array }
  | { type: 'encode-end' }
  /**
   * Colour conversion (ADR-0013): an image's ICC profile, then 'chunk's of whole RGBA8 rows. Each comes back
   * as a 'chunk' in sRGB at the same offset, in any order; the renderer closes the port when it has them all.
   */
  | { type: 'convert-start'; width: number; components: 1 | 3; icc: Uint8Array };

export type EncodeReply =
  { type: 'encoded'; bytes: Uint8Array } | { type: 'error'; code: CodecErrorCode; message: string };

/** main → codec host (over process.parentPort), with one MessagePort attached. */
export type CodecJob =
  | { type: 'decode'; requestId: string; path: string; limitInputPixels: number }
  | { type: 'encode'; requestId: string }
  | { type: 'convert'; requestId: string }
  /**
   * A batch run (FR-BAT-01..04) planned by main: paths it resolved and output names it chose. Events go back
   * over the port; main may send `{ type: 'cancel' }` on it.
   */
  | { type: 'batch'; requestId: string; run: BatchRun };
