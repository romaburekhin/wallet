# Phase 8: the Juice design

Status: approved by Roma, 2026-12-09.

## Intent

Roma tried Juice-1, an AI design model (tryjuice.ai), on the dashboard: a written brief with the demo figures went in, a static HTML page came back. A throwaway spike carried that look into the real app (branch `worktree-agent-a0b22ac865a61283b`, commits `dbb56d1`, `63adbd8`, `5dd08ec`) and Roma reviewed it live on the demo copy. He likes it, picked the "slate" dark mode out of four variants, asked for a crisper light theme and for units on the heatmap cell values, and approved making it the app's design.

## Goals

- The spike's look becomes the app's look in both themes, on every page, not only the dashboard.
- Light theme: light grey page (#f3f4f6), white cards with a thin border and a faint shadow, Roboto, near-black ink, mint for up and coral for down (tokens as in the spike's last commit).
- Dark theme: "slate" (page #161b22, cards #1f2630, border #2d3642, ink #e6edf3), with the spike's dark mint and coral.
- Dashboard as in the spike: net worth figures and the chart in one card; heatmap cells in mint/coral with intensity, each cell showing the main value and the other unit underneath, both with their unit ("+1.3%", "+₽69.8K"); the class table with small bars; thin breakdown bars.
- Check-in, History, Plan vs actual, Settings and dialogs carry the same language: same type scale, toggles, chips, tables, buttons; no leftover violet accent or old weights.
- Tests pass; the README screenshots show the new design.

## Non-goals

- Changing what any page shows or does. This is a visual change only: no API, no data, no behaviour changes.
- More Juice generations. The other pages are dense tables where Juice is weak; they take the dashboard's language instead.
- A dark-variant picker. The spike's `?dark=` switch and the extra variants go.
- The "motion and celebrations" ideas first written into phase 8; they stay as ideas.

## Anti-goals

- Text smaller than 11px, or grey text that is hard to read on either theme.
- Explanatory captions under card titles (Roma dislikes them).
- A W logo mark: the sidebar keeps the plain "Wallet" text logo.
- Any real figure in tests, mocks or docs (the repo is public).

## Approaches

1. **Clean up the spike branch and merge it (chosen).** The spike already holds the reviewed look; a frontend-dev finishes it: removes the variant picker, extends the look to the other pages, fixes the tests. Cheapest, and Roma has seen exactly this.
2. Rebuild from scratch on main using the spike as a reference. Cleaner history, but repeats work Roma already approved and risks drifting from it.
3. Ship the dashboard only and leave the other pages on the tokens. Rejected: the app would look half-done.

## Left to the builder

- How each page maps onto the new language, within the goals above; anything unclear is shown to Roma in the demo.
- The exact light/dark values for components the spike did not touch, derived from the existing tokens.
