# Bountystash Console (`bountystash-console`)

> Modern Brutalist, 3D Spatial Systems Console & Interactive Workstation for **Matt Ji** (`shaoyanji`). Built with zero framework dependencies, with a **14 KB gzip budget** for each locale's home page.

![Status](https://img.shields.io/badge/status-active-00ff66?style=flat-square)
![Gzip Budget: 12.44 KB EN, 12.81 KB DE](https://img.shields.io/badge/14KB%20gzip%20budget-12.44%20KB%20EN%20%2F%2012.81%20KB%20DE-1f69ff?style=flat-square)
![Dependencies](https://img.shields.io/badge/dependencies-0-00ff66?style=flat-square)
![WebGL Bloat](https://img.shields.io/badge/WebGL-0KB-blueviolet?style=flat-square)

---

## ⚡ Architectural Highlights

- **3D Card Deck**: Uses CSS depth transitions to navigate through five sectors (`00 CONSOLE` → `01 SYSTEMS` → `02 ALGORITHMS` → `03 CAPITAL $100M+` → `04 FOUNDATION`).
- **Sector Telemetry (Right Pane)**: Each sector has its own inline SVG diagram. The panels travel with the cards and are hidden on narrow screens:
  - **Sector 00 (Console)**: Animated radar grid & Gutach / Freiburg location label
  - **Sector 01 (Systems)**: Go ledger intake and a NixOS host diagram
  - **Sector 02 (Algorithms)**: FSVM Fibonacci waveform & code-width annotation
  - **Sector 03 (Capital)**: Diurnal solar yield curve & $100M+ asset valuation
  - **Sector 04 (Foundation)**: Golden ratio spiral ($\phi = 1.61803$) & Mines / Freiburg credentials
- **Dual-Mode Engine (3D HUD ↔ Flat Doc)**:
  - **3D HUD Mode**: Shows one active card at a time, with button, wheel, touch, and keyboard navigation.
  - **Flat Doc Mode**: Shows all sectors in one scrolling document, with sticky telemetry within each desktop section. The sector navigation follows the scroll position.
- **14 KB Gzip Budget**: The English home page (`/`) builds to **12.44 KB** (12,738 bytes) and the German home page (`/de/`) to **12.81 KB** (13,115 bytes), including inline CSS, JavaScript, and SVG. The build warns if either home page exceeds 14,336 bytes gzipped; going over budget does not fail the build.
- **Modern Brutalist Aesthetics**: Cobalt accents, high-contrast typography, HUD headers and footers, and a dark/light theme restored from local storage before rendering.

---

## 🛠 Project Structure

```
.
├── assets/                  # Source share cards (og.png and og-de.png)
├── data/
│   ├── portfolio.json       # English profile and project data
│   └── portfolio.de.json    # German profile and project data
├── dist/                    # Generated Cloudflare Pages deployment; do not edit by hand
│   ├── index.html           # English home page
│   ├── contact/             # Contact form and thanks/ confirmation page
│   ├── work/                # Work index and per-project case studies
│   ├── de/
│   │   ├── index.html       # German home page
│   │   ├── kontakt/         # German contact form and danke/ confirmation page
│   │   └── work/            # German work index and case studies (same project slugs)
│   ├── _worker.js           # Cloudflare Pages advanced-mode Worker
│   ├── style.css            # Shared stylesheet for contact and work pages
│   ├── robots.txt
│   ├── sitemap.xml
│   ├── og.png
│   └── og-de.png
├── test/                    # node:test suites for the Worker, Decision core and built pages
├── scripts/
│   ├── build.js             # Zero-dependency build and home-page gzip budget reporting
│   └── pre-push.sh          # Optional preview deployment hook
├── src/
│   ├── template*.html       # English and German home page templates
│   ├── contact*.html        # Contact form templates
│   ├── thanks*.html         # Contact confirmation templates
│   ├── work*.html           # Work index and case-study templates
│   ├── home.js              # Home page navigation and controls
│   ├── decision*.{html,js,css} # /decision/ operator page; decision-core.js holds the client and SVG renderers
│   ├── page-script.js       # Shared work-page controls
│   ├── style.css            # Source stylesheet
│   └── contact-worker.js    # Source for dist/_worker.js
└── package.json
```

---

## 🚀 Development & Build

```bash
# Build dist/ and report each home page's gzipped size
npm run build

# Run the Worker, Decision Plane and build tests (Node 22+, no dependencies)
npm test

# Preview the static routes at http://localhost:3000
python -m http.server 3000 --directory dist
```

The static preview does not run the Worker or handle API requests.

---

## 👤 Author

**Matt Ji** (`shaoyanji`)  
Founder, [Bountystash](https://bountystash.com) · Senior Systems & Infrastructure Engineer  
- GitHub: [@shaoyanji](https://github.com/shaoyanji)  
- Email: [matt@bountystash.com](mailto:matt@bountystash.com)

---

## Backend

`src/contact-worker.js` is copied to `dist/_worker.js` for Cloudflare Pages
advanced mode. The Worker serves static routes through `env.ASSETS`. With
`BOUNTYSTASH_API` set to the console backend (`cmd/console-api` in
`shaoyanji/bountystash`), it proxies:

| Route | Behaviour |
| :--- | :--- |
| `POST /api/contact` | The backend stores the message **before** mailing it. The Worker sends via Resend directly if no backend is configured, the backend is unreachable, or it returns a 5xx. |
| `GET /api/status` | Proxied when configured: version, uptime, database state, and counts. Returns 404 without a configured backend or 502 if it is unreachable. |
| `GET /api/work` | Proxied when configured: public work only, newest first. Returns 404 without a configured backend or 502 if it is unreachable. The static work pages do not depend on this endpoint. |

### Decision Plane (`/api/v1/decision/*`)

With `BOUNTYSTASH_API` set, the Worker also proxies a **GET-only, exact-route
allowlist** of the Decision Plane read API to the backend's `/api/v1/decision/`
routes (branch `feat/decision-saas-kelly-shannon` of `shaoyanji/bountystash`).
Anything else under that prefix is refused (`404`, `405` for a wrong method,
`400` for encoded or dot segments and unknown or malformed query parameters),
and nothing is forwarded.

| Route | Query |
| :--- | :--- |
| `GET /api/v1/decision/usage` | `recent` (0 to 200) |
| `GET /api/v1/decision/contexts` | `vertical` (`work_queue`, `cve_terminal`, `energy_ppa` or `eval_pipeline`) |
| `GET /api/v1/decision/ledger` | `context_id`, `vertical` (same four values), `after`, `limit` (1 to 500) |
| `GET /api/v1/decision/ui/risk-frontier` | `context_id` (required) |
| `GET /api/v1/decision/ui/reliability-curve` | `context_id` (required) |
| `GET /api/v1/decision/ui/capacity-heatmap` | none |
| `GET /api/v1/decision/models/{id}/latest` | none |

The Worker holds no decision credential. It forwards the caller's
`Authorization: Bearer <tenant token>` header (and no cookies or `Origin`), and
returns the backend's status (`401`, `403`, `404`, `429`, ...) with `Retry-After`,
`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`,
`WWW-Authenticate` and `Content-Type`. Responses are `Cache-Control: no-store`.
Without a backend the routes answer `404 {"error":"decision plane not configured"}`.

The page at `/decision/` (linked as `DP` in the home HUD) holds the tenant token
in `sessionStorage` for that tab only and shows the usage strip, Risk Frontier,
Calibration, Capacity heatmap and Ledger views. Contexts come from
`GET /contexts`, and each view reads its enriched feed directly (gate details,
sigma_p2 and OOD fields, per-cell channel and allocation numbers, `latest_plan`).
The ledger, `/models/{id}/latest` and ledger-derived contexts are fallbacks for an
older backend. Views load on demand, because the `sandbox` tier allows a burst
of 5 requests. The ledger view passes `?vertical=` to the server
when a vertical is selected and recomputes the hash chain in the browser (a
vertical-filtered chain has gaps by design, so only consecutive records are
link-checked). It reports `VERIFIED`, `LINKED` (links intact, payload
digests not reproducible from the response text) or `BROKEN`.

Set the `RESEND_API_KEY` secret for direct mail delivery and, optionally,
`BOUNTYSTASH_API` to the backend origin. The Worker runs server-side and is not
counted in either home page's gzip budget.

The origin is `https://api.bountystash.com`: a Cloudflare Tunnel from clanker,
so it is outbound only and needs no inbound port on a box with no public
address. `api` is a proxied CNAME to the tunnel, whose ingress answers 404 for
`/admin` before the request reaches the backend, so the operator page is never
on the public edge. When clanker is suspended the tunnel drops, and the Worker
falls back to direct contact mail via Resend if configured. The two proxied API
routes are unavailable until the backend returns.
