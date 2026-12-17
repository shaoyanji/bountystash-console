# Bountystash Console — Development & Polish TODO

## 1. Multi-Language Support (Localization)
- [x] **German (Deutsch) Localization**:
  - [x] Add `data/portfolio.de.json` with German translations:
    - Profile title: *Leitender System- und Infrastrukturingenieur*
    - Subtitle: *Go • NixOS • Verteilte Systeme • Energie- und Quantitative Infrastruktur*
    - Sector titles: `00 KONSOLE`, `01 SYSTEME`, `02 ALGORITHMEN`, `03 KAPITAL 100M+$`, `04 FUNDAMENT`
    - Experience, telemetry labels, and bio descriptions in idiomatic German.
    - The stated level is B2, per the CV; do not upgrade it in copy.
- [x] **Language Switcher UI**:
  - [x] Add a home page HUD link to the other locale (`DE` on English, `EN` on German).
  - [x] Dual-artifact routing: `/` for English, `/de/` for German.
  - [x] Render each locale as its own static page, with no client-side translation.
- [x] **14 KB Gzip Budget Maintenance**:
  - [x] Report gzip sizes for both home pages and warn, without failing the build, above 14,336 bytes.
  - [x] Track the current measurements in the [README](README.md).

---

## 2. Final Touch-Ups & Visual Polish
- [x] **3D Spatial Depth Engine & Gestures**:
  - [x] CSS depth transitions between cards, with wheel and trackpad navigation.
  - [x] Touch gesture swipe mapping (swipe-to-depth up/down) for mobile devices.
  - [x] Retro CRT scanline filter toggle in HUD with persistent `localStorage`.
  - [x] Web Audio API procedural sound synthesizer (subtle sine clicks on navigation).
- [x] **Telemetry Visualizations (Right Pane)**:
  - [x] High-DPI inline SVG telemetry rendering across all 5 sectors.
  - [x] Animated radar with a Gutach / Freiburg location label and a diurnal solar yield curve.
  - [x] Per-sector telemetry pane on desktop, hidden on narrow screens.
- [x] **Accessibility & Fallbacks**:
  - [x] Semantic HTML sections, ARIA labels, and keyboard navigation (0–4, Up/Down, Page Up/Down).
  - [x] Flat Document mode (`FLAT DOC`) for linear reading, with reduced-motion support.

---

## 3. Deployment & CI/CD Pipeline
- [x] **Git Pre-Push Cloudflare Nudge Hook**:
  - [x] Optional hook provided in `scripts/pre-push.sh`.
  - [x] Prompts interactively to deploy the updated build to Cloudflare Pages preview.
  - [x] Skips non-interactive pushes. The prompt defaults to no after 15 seconds with `gum` or 10 seconds with the shell fallback.
- [x] **Production Promotion Protocol**:
  - [x] Keep preview isolated at `https://preview.cv-resume-40q.pages.dev`.
  - [x] Production deployed 2026-11-12 (build `2d4d5b71`) — a Pages environment variable only reaches a new deployment, so setting `BOUNTYSTASH_API` required one.
  - [ ] Redeploy belongs to `task bountystash:deploy:prod`, not a hand-run wrangler command.


---

## 4. Backend

- [x] **Console backend (`cmd/console-api`)**:
  - [x] `POST /api/contact` stores the message before mailing it, so a Resend outage no longer loses the enquiry.
  - [x] `GET /api/status` and `GET /api/work` expose the engine's state and public work.
  - [x] Worker proxies to `BOUNTYSTASH_API` and falls back to the local Resend path.
  - [x] Point `BOUNTYSTASH_API` at a public origin — `https://api.bountystash.com`, a Cloudflare Tunnel from clanker — and prove it: the site's `/api/status` serves the backend's own JSON, and a posted enquiry landed a row in `console_messages`.
  - [x] Keep the fallback on purpose. clanker suspends when idle, so the tunnel drops; the form should still mail then instead of failing.
