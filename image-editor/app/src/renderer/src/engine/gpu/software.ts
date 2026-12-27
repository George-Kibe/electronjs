/**
 * Whether WebGL draws on the processor instead of a graphics card: with Chromium's own software renderer, Windows'
 * or Mesa's. Everything works, only slower, and the app says so (NFR-COMP-01).
 */
export const isSoftwareRenderer = (renderer: string): boolean =>
  /swiftshader|basic render driver|llvmpipe|softpipe/i.test(renderer);
