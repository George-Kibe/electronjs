import type { DocSnapshot, LayerSnapshot } from './snapshot';

/** CSS generic families: available everywhere, so text in them always stays editable. */
export const GENERIC_FONTS: ReadonlySet<string> = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
]);

/**
 * PSD text and the installed fonts (FR-DOC-07), on the page (which knows the fonts), apart from the parser so
 * the page never loads ag-psd.
 */
export type FontFace = { family: string; postscriptName: string; style: string };

/**
 * Checks the imported text against the installed fonts (on the page, which has them): each run's PostScript
 * name picks its family and face; text with a font that is not installed becomes pixels (its PSD rendering),
 * as FR-DOC-07 asks. With no font list (the API refused), text stays editable. Returns the missing families.
 */
export function applyFonts(doc: DocSnapshot, installed: FontFace[] | null): string[] {
  if (!installed) return [];
  const byPostscript = new Map(installed.map((f) => [f.postscriptName.toLowerCase(), f]));
  const families = new Set(installed.map((f) => f.family.toLowerCase()));
  const missing = new Set<string>();
  const visit = (list: LayerSnapshot[]): LayerSnapshot[] =>
    list.map((l) => {
      if (l.type === 'group') return { ...l, children: visit(l.children) };
      if (l.type !== 'text') return l;
      let ok = true;
      for (const p of l.text.paragraphs)
        for (const r of p.runs) {
          const face = r.font.postscriptName
            ? byPostscript.get(r.font.postscriptName.toLowerCase())
            : undefined;
          if (face) {
            r.font.family = face.family;
            if (/italic|oblique/i.test(face.style)) r.font.style = 'italic';
          } else if (
            !families.has(r.font.family.toLowerCase()) &&
            !GENERIC_FONTS.has(r.font.family.toLowerCase())
          ) {
            ok = false;
            missing.add(r.font.family);
          }
        }
      if (ok) return l;
      const { text: _text, transform: _transform, type: _type, ...rest } = l;
      return { ...rest, type: 'raster' };
    });
  doc.layers = visit(doc.layers);
  return [...missing];
}
