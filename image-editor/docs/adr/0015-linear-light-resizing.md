# ADR-0015: Image Size can average light when it makes an image smaller

- **Status:** Proposed (implemented in M5 slice 4; for the maintainer to review)
- **Date:** 2026-12-27
- **Deciders:** maintainer (approved the slice at the start of M5, 2026-11-30; to confirm the details), Claude
  Code (author)
- **Related requirements:** FR-TRF-02
- **Amends:** [ADR-0004](0004-colour-management-srgb-8bit.md) (all resampling in gamma-encoded sRGB). Blending,
  adjustments, blurs and every other kind of resampling stay as they are.

## Context

Making an image smaller averages neighbouring pixels. We average their sRGB values, as most editors do at first.
An sRGB value is not proportional to light: 128 is a fifth of the light of 255, not half. So the average gives less
light than the pixels had. Even areas and soft changes look the same, but fine detail with high contrast gets
darker: stars, lights at night, thin bright lines. Measured with our own code:

| Bicubic | sRGB values averaged | Light averaged |
| --- | --- | --- |
| Black and white squares of 1 px, at half the size (188 is right) | 128 | 188 |
| White line of 1 px on black, at a quarter: light that is left | 19 % | 106 % |
| Black line of 1 px on white, at a quarter: light that it takes | 205 % | 106 % |
| Hard edge from 30 to 230, at a third: darkest value beside it | 28 | 11 |
| Hard edge from 60 to 200, at three times the size: darkest value beside it | 50 | 17 |

The last two rows are the price. Bicubic and Lanczos sharpen edges by going a little past them, and in light the
dark side of an edge goes much further. On four pictures of 8 megapixels at a quarter of the size, the two ways
differ by less than one level on average, and by up to 52 at fine bright lines.

## Options considered

1. **Only sRGB values, as before.** Familiar results, but the lights of a night picture fade.
2. **Always light when the image gets smaller.** The right brightness, but it changes a result that users know, and
   the darker edges show in pictures with hard, high-contrast edges.
3. **A checkbox in the Image Size dialog, off at first (chosen).** Which one looks better depends on the picture,
   so the choice belongs where the picture is resized.
4. **Only a setting in Preferences.** Hard to find, and out of sight when it matters.

## Decision

The Image Size dialog has a checkbox "Linear light". It is off at first, and the last choice is remembered
(`general.linearResize`).

- It works when the image gets smaller. When it gets larger in either direction, the checkbox is greyed out and
  sRGB values are averaged: there is little to average, and the dark edges would be four times as strong.
- Nearest neighbour averages nothing, so it is greyed out there too.
- Layer masks and saved selections hold coverage, not light. They come out the same either way.
- Results are 8-bit sRGB as before, each rounded to the nearest value. It takes no longer: 24 MP to 6 MP needs
  2.3 s with Bicubic either way.

## Consequences

- Positive: fine bright detail keeps its brightness, for those who want it, and nobody's results change unasked.
- Negative / trade-offs: one more choice in a dialog. With Bicubic and Lanczos, hard edges get a darker rim;
  Bilinear has none.
- Follow-ups: see below.

## For review

1. **Off at first.** On would give the right brightness by default, and change results that users know.
2. **Export As and Batch still average sRGB values.** They resize in codec-host with sharp, which is a sensitive
   area. The same option there would be a step of its own.
3. **Free Transform and rotation too.** They mix enlarging and reducing, and Free Transform's preview on the GPU
   would have to change with it.
