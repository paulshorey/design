# AGENTS.md — notslop.design

Operational guide for engineers and AI agents working in `paulshorey/design`.

## Architecture at a Glance

One Node.js gateway (`server/index.mjs`) serves the entire domain on a single external port (`PORT`, default `3000`, `HOST=0.0.0.0`):

- **Level 0 (`/`) and Level 1 (`/about`, `/<client>`)** → `apps/marketing` (Vite + React SPA).
  - `/<client>` pages are **auto-generated** from `GET /api/sites`, which scans `sites/<client>/<design>/`.
- **Level 2 (`/<client>/<design>/...`)** → standalone minisites in `sites/<client>/<design>/`.
  - Requests to `/<client>/<design>` without a trailing slash receive a `302` redirect to `/<client>/<design>/` so relative links (`styles.css`, `assets/...`, `donate.html`) always resolve inside the minisite.
  - Requests to `/<client>/<design>.zip` download a `.zip` archive of the minisite's public files (pre-built into `dist/zips/` by `pnpm build` for production and generated on demand in dev or if source files changed).
  - For static/built minisite serving and `.zip` archives, internal top-level files (`site.json`, `server.mjs`, `server.js`, `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `README.md`, `review/`, `archive/`, `vite.config.*`), `node_modules/`, and hidden dotfiles (except `.well-known/`) are excluded (returning `404` over HTTP). Avoid naming public static routes `review/`, `archive/`, or `README.md`. (In dev mode, Vite minisites are proxied directly to their local Vite dev server.)

## Adding a New Client Showcase (`sites/<client>/<design>/`)

1. **Choose URL slugs:** `sites/<client>/<design>/` maps to:
   - Client hub page: `/<client>` (avoid reserved top-level slugs: `about`, `api`, `assets`, `healthz`, and `__notslop_*`)
   - Minisite URL: `/<client>/<design>/`
2. **Copy cleanly — never commit junk or private archives:**
   - Exclude `.git/` and `node_modules/`.
   - Delete any private `archive/` directory before committing.
3. **Add `site.json`** in `sites/<client>/<design>/site.json`:
   ```json
   {
     "title": "Client — Concept 1",
     "clientName": "Client Display Name",
     "description": "Short summary shown on /<client>.",
     "type": "static",
     "status": "In Review",
     "tags": ["Static HTML/CSS", "Multi-Page"]
   }
   ```
4. **Configure by minisite type (and port rules):**

| Minisite Type | Supported Today? | Config Required | Port Rule |
| --- | --- | --- | --- |
| **Static HTML/CSS/JS** (e.g. `mentormysteps/design1`) | Yes (zero build) | `"type": "static"`. Ensure HTML/CSS links are relative (`styles.css`, `assets/...`), not root-relative (`/styles.css`). Optional standalone `server.mjs` is NOT needed by the gateway, though safe to include for standalone local use. | **No port needed.** Gateway serves files directly on `PORT=3000`. |
| **Vite SPA** (e.g. `<client>/<design>`) | Yes (auto-built & HMR) | `"type": "vite"`. Set `base: '/<client>/<design>/'` in `vite.config.js` (and router `basename="/<client>/<design>"`). `scripts/build-all.mjs` builds it into `dist/`. | **No hardcoded port.** `scripts/dev.mjs` allocates free loopback ports (`127.0.0.1:5174+`) automatically in dev; production serves static `dist/` from gateway `PORT=3000`. |
| **Next.js static export** (`output: 'export'`) | Yes (static serving; `scripts/build-all.mjs` builds it in production if `package.json` has a `build` script; manual build in dev) | Set `output: 'export'`, `basePath: '/<client>/<design>'`, `trailingSlash: true` in `next.config.*`. Set `"type": "spa"`, `"root": "out"`, `"spaFallback": false` in `site.json`. | **No port needed.** Gateway serves static `out/` on `PORT=3000`. |
| **Next.js SSR / custom Node.js backend** | Gateway proxy exists; process supervision not yet automated | Set `basePath: '/<client>/<design>'` (for Next.js) and `"type": "proxy"`, `"target": "http://127.0.0.1:<port>"` (or Railway private URL `http://<service>.railway.internal:<port>`) in `site.json`. | Must listen on a dedicated **internal port** (never `3000`) or run as a **separate Railway service** on Railway's private network. |

5. **Default to light mode only (unless dual theme is requested):**
   - Always build client showcases for **light mode by default** unless the user explicitly asks to support both light and dark modes.
   - Lock light-only sites against browser auto-darkening (Chrome Auto Dark Theme, Safari Adaptive Dark Mode, Dark Reader, etc.):
     - Add `<meta name="color-scheme" content="only light">` and `<meta name="darkreader-lock">` inside `<head>` on every HTML page.
     - Set `color-scheme: only light;` on `:root` and `html`, and declare explicit light `background-color` and `color` on `html`, `body`, and light headers/sections so dark-mode browsers never invert white surfaces behind dark logos or text.

## Local Development & Testing

- **Docker live watch (no host Node/pnpm needed):**
  ```bash
  docker compose -f compose.dev.yaml up --build
  ```
  Mounts `./sites` read-only into `/host-sites` and mirrors non-`node_modules` files into `/app/sites` so Linux container dependencies stay isolated from macOS/Windows host `node_modules`.
- **Native live watch:** `pnpm dev`
- **Production verification:**
  ```bash
  pnpm build
  pnpm test
  pnpm run railway:config:check
  ```

## Deployment (Railway)

See [.railway/README.md](.railway/README.md) for project/environment IDs and IaC commands.

- **`main` branch** → Railway `dev` environment (`https://design-dev-39b0e7b8.up.railway.app`)
- **`prod` branch** → Railway `production` environment (`https://design-production-74ac44f4.up.railway.app`)
- Railway builds the root `Dockerfile` (`runner` stage) automatically on push.
- Promote `dev` to `production` with a fast-forward merge from `origin/main` into `prod`:
  ```bash
  git fetch origin
  git checkout prod
  git merge --ff-only origin/main
  git push origin prod
  git checkout main
  ```
