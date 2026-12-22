# ADR-0012: axe-core checks accessibility in the E2E tests (an MPL-2.0 test-only dependency)

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** maintainer (decided at the start of M5), Claude Code (author)
- **Related requirements:** NFR-UX-01

## Context

NFR-UX-01 asks for WCAG 2.2 AA on all UI chrome. The standard automated checker is axe-core (Deque, with
`@axe-core/playwright` for Playwright), actively maintained and used by most accessibility tooling. Both are
MPL-2.0, which is not on AGENTS.md's list of licenses that need no decision (MIT, Apache-2.0, BSD, ISC,
LGPL-dynamic).

## Options considered

1. **axe-core as a dev dependency (chosen).** Hundreds of WCAG rules, kept up to date with WCAG 2.2.
2. **In-house checks.** No new license, but a fraction of the rules, and ours to keep correct.

## Decision

Use `@axe-core/playwright` 4.14.0 with `axe-core` pinned to 4.14.0 (a pnpm override), as **devDependencies
only**. MPL-2.0 is file-level copyleft: it applies to the axe files themselves, which we neither modify
nor ship. They run in the E2E tests (`e2e/a11y.spec.ts`), never in the app, and electron-builder packs
only `out/` and `package.json`. The maintainer chose this at the start of M5.

## Consequences

- Positive: broad, current WCAG 2.2 A/AA coverage of every window, options bar and dialog in CI.
- Negative: a non-allow-listed license in the dev toolchain, so it must stay out of the shipped app: a change
  that bundles it needs a new decision.
- Follow-ups: the manual part of the audit (screen readers, the Narrator / VoiceOver / Orca pass) stays on
  the release checklist (docs/07 §8).
