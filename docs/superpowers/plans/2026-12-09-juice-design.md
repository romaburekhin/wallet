# Phase 8: the Juice design, implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the reviewed Juice spike and make it the app's design in both themes, on every page.

**Architecture:** Visual change only, all in `frontend/`. The look lives in the theme tokens in `frontend/src/index.css` (light block and `[data-mode='dark']` block) plus the dashboard components the spike reshaped. Work continues on the spike's commits, on branch `juice-design`.

**Tech Stack:** React 19, TypeScript, Vite, Tailwind 4, Recharts, vitest.

**Spec:** `docs/superpowers/specs/2026-12-09-juice-design-design.md`

## Global Constraints

- Visual only: no API, schema, data or behaviour changes; every existing toggle and feature keeps working.
- Light: page #f3f4f6, white cards, thin border, faint shadow, Roboto, mint up / coral down (the spike's last commit `5dd08ec` holds the values).
- Dark: "slate" (page #161b22, card #1f2630, border #2d3642, ink #e6edf3).
- No text smaller than 11px. No captions under card titles. Sidebar logo stays the plain "Wallet" text.
- No new npm dependencies. Fonts stay on the Google Fonts link in `frontend/index.html`.
- Made-up numbers only in tests and mocks (the repo is public).
- Never open or click the live app (:5173 / :8010). Look at the work with `VITE_API_PROXY_TARGET=http://localhost:8011 npx vite --port 5175 --strictPort` against the demo backend.
- Commits as `romaburekhin <romaburekhin@gmail.com>` (repo-local identity; do not change git config).

## Review Focus

1. Display currency USD or EUR: heatmap cells, hero and tables show $ / €, never ₽.
2. Invest mode (All / Invest toggle): the Invest hero, heatmap per asset and breakdowns look right in both themes.
3. Empty database (after "Remove demo data"): dashboard, history, plan and check-in empty states render cleanly in the new layout.
4. Window 1024–1280 px wide: the net worth card stacks or shrinks its chart without overlap; the heatmap scrolls sideways instead of squeezing.
5. Dark mode chosen by "Follow system" as well as by the moon toggle: both give slate.

---

### Task 0 (tech lead): branch and docs

- [ ] Commit the spec, this plan, and the corrected phase 8 row in `docs/PLAN.md` and `docs/PLAN-overview.md` on `main`; push.
- [ ] Create branch `juice-design` at the spike's head (`5dd08ec`), rebased onto `main`.

### Task 1 (frontend-dev): finish the dashboard and the theme

**Files:**
- Modify: `frontend/index.html` (font link; remove the spike's `?dark=` script)
- Modify: `frontend/src/index.css` (remove the `[data-dark=…]` variant blocks and the SPIKE comment)
- Modify: `frontend/src/lib/changeHeatmap.ts`, `frontend/src/components/ChangeHeatmap.tsx`
- Test: `frontend/src/lib/changeHeatmap.test.ts` and the 27 failing dashboard tests

**Interfaces:**
- Produces: `cellLabel(change: WeeklyChange, mode: ChangeMode, ccy: string): string` exported from `lib/changeHeatmap.ts` (moved from `ChangeHeatmap.tsx`).

- [ ] **Step 1: Write failing tests for `cellLabel`** in `changeHeatmap.test.ts`:
  - percent mode, percent 1.3 → `"+1.3%"`; percent -0.1 → `"-0.1%"`
  - amount mode, delta 69800, RUB → `"+₽69.8K"`; delta -6800, USD → `"-$6.8K"`; delta 931, EUR → `"+€931"`
  - percent mode with no percent → `""`
- [ ] **Step 2:** `npx vitest run src/lib/changeHeatmap.test.ts` → FAIL (not exported).
- [ ] **Step 3:** Move `cellLabel` into `lib/changeHeatmap.ts` and export it; `ChangeHeatmap.tsx` imports it.
- [ ] **Step 4:** Remove the dark-variant picker (script in `index.html`, `[data-dark=…]` blocks in `index.css`). Load Roboto weights `400;500;600;700` so `font-medium` and `font-semibold` render as intended.
- [ ] **Step 5:** Update the 27 failing tests to the new markup. Keep what they prove (values, order, signs, toggles, accessibility names); change only selectors, class names, text layout and the `heatBackground` mix numbers. Do not delete a test to make it pass.
- [ ] **Step 6:** `npx tsc -b && npx vitest run && npm run lint` → all green.
- [ ] **Step 7:** Commit: `phase 8: finish dashboard restyle, units in heatmap cells, tests`.

### Task 2 (frontend-dev): carry the look to the other pages

**Files:** whatever the audit finds, typically `frontend/src/pages/{CheckInPage,HistoryPage,PlanPage,PlaceholderPages}.tsx`, `frontend/src/features/checkin/*`, `frontend/src/components/plan/*`, `frontend/src/components/ui/*`, `frontend/src/components/layout/DemoBanner.tsx`.

- [ ] **Step 1: Audit** every page in both themes on :5175: Check-in (all steps incl. Interest and Review, the stepper, the grid, dialogs), History, Plan vs actual (table, interest dialog, summary), Settings, the demo banner and the remove dialog, empty states. List what still looks like the old design: violet accent or focus rings where the dashboard uses ink, heavy headings, old pill or button shapes, shadows on cards, captions, text under 11px, low-contrast grey.
- [ ] **Step 2:** Fix the list using the existing tokens and the shared `ui/*` components first (one fix in `ui/button.tsx`, `ui/card.tsx`, `ui/fields.tsx`, `ui/badge.tsx`, `ui/dialog.tsx` beats per-page overrides). Asset-class colours (`--chart-*`) stay; they are data colours, not the accent.
- [ ] **Step 3:** Check the Review Focus items 1–5 by eye and fix what breaks. Check: `grep -rnE "text-\[(8|9|10)px\]" frontend/src` → no hits.
- [ ] **Step 4:** `npx tsc -b && npx vitest run && npm run lint` → all green.
- [ ] **Step 5:** Take light and dark screenshots of Dashboard, Check-in (a block step), Review, History and Plan at 1280 px; give the paths in the report.
- [ ] **Step 6:** Commit: `phase 8: new design on check-in, history, plan and dialogs`.

### Task 3 (tech lead): review, demo, merge

- [ ] code-reviewer on `main...juice-design`; fixes by frontend-dev; tech lead verifies them.
- [ ] Demo to Roma on :5175 (both themes, all pages); his feedback becomes a fix round on the same branch.
- [ ] Merge procedure (squash, `VIRTUAL_ENV= make test lint` green, push), then `make demo` and new README screenshots in `docs/screenshots/` (dashboard light, dashboard dark, check-in, review, plan).
- [ ] Phase 8 rows marked done in both plan files; remove the spike worktree and branches.
