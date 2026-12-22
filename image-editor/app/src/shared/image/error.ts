import type { CodecErrorCode } from '../schemas';

/** Why an image could not be opened, with a message for the user. */
export class ImageError extends Error {
  constructor(
    readonly code: CodecErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ImageError';
  }
}

export const unsupported = () => new ImageError('UNSUPPORTED_FORMAT', 'This file is not a supported image.');
export const corrupt = () =>
  new ImageError('CORRUPT_IMAGE', 'The image appears to be damaged and could not be read.');
