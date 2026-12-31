# notslop.design

Path-based multi-site platform for **notslop.design** (a design showcase by Paul Shorey). One server and one domain host the primary showcase app at level-0/1 paths and completely isolated client minisites at level-2 paths.

## Routing Architecture

A lightweight Node.js gateway (`server/index.mjs`) routes every request:

| URL Pattern | Level | Routed To |
| --- | --- | --- |
| `/` | Level 0 | Primary showcase app (`apps/marketing`) |
| `/about` | Level 1 | Primary showcase app (client-side SPA route) |
| `/mentormysteps` | Level 1 | Primary showcase app (client showcase page) |
| `/mentormysteps/design1/` | Level 2 | Standalone static HTML/CSS site (`sites/mentormysteps/design1`) |
| `/mentormysteps/design1.zip` | Level 2 | Downloadable `.zip` archive of `sites/mentormysteps/design1` public files |
| `/mentormysteps/design2/` | Level 2 | Standalone static HTML/CSS site (`sites/mentormysteps/design2`) |
| `/mentormysteps/design2.zip` | Level 2 | Downloadable `.zip` archive of `sites/mentormysteps/design2` public files |
| `/api/sites` | Internal API | Auto-discovered JSON catalog of clients and minisites |
| `/healthz` | Internal API | Health check for Docker and remote hosts (Railway, etc.) |

### Key Routing Details

- **Auto-discovery**: Any folder under `sites/<client>/<design>/` is automatically served at `/<client>/<design>/`, exposed as a downloadable archive at `/<client>/<design>.zip` (excluding internal files like `site.json`, `server.mjs`, `README.md`, `review/`, dotfiles, and `node_modules/`), and listed on `/<client>`.
- **Canonical trailing slash**: Visiting `/<client>/<design>` redirects (`302`) to `/<client>/<design>/` so relative links (`./styles.css`, `./app.js`, `./materials.html`) always resolve inside the minisite.
- **Asset safety**: Main marketing assets (like `/assets/*`) never collide with level-2 minisite routes. Nonexistent `/<client>/<missing>` paths return HTTP `404`.
- **Three minisite types supported**:
  1. **Vite / SPA apps** — `vite.config.js` with `base: '/<client>/<design>/'`, built to `dist/`, with SPA fallback for internal subroutes.
  2. **Pure static HTML/CSS/JS** — drop `index.html` + assets directly in `sites/<client>/<design>/` (zero build step).
  3. **Custom Node.js server (reverse proxy)** — add a `site.json` with `{ "type": "proxy", "target": "http://127.0.0.1:4100", "stripPrefix": false }` to proxy HTTP + WebSockets to a standalone Node.js server.

---

## Local Setup & Running with Docker (Fresh Computer)

The only prerequisite is **Docker Desktop** installed and running (you do **not** need Node.js or pnpm installed on your host machine).

### 1. Verify Docker CLI is Ready

Open a terminal in the project folder and check Docker:

```bash
cd /path/to/design
docker info --format '{{.ServerVersion}}'
docker compose version
```

> **macOS PATH note:** If `docker: command not found` appears even though Docker Desktop is running, either enable **Settings → Advanced → Allow the default Docker socket / System CLI** in Docker Desktop, or add Docker's binaries to your shell `PATH`:
> ```bash
> export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"
> ```

### 2. Build a New Image and Start the Production Container

To build the multi-stage production image (`notslop-design:local`) and start the container on port `3000`:

```bash
docker compose up --build
```

Run it in the background (detached) instead:

```bash
docker compose up --build -d
```

To use a different host port (for example `8080`):

```bash
PORT=8080 docker compose up --build -d
```

Open in your browser:
- `http://localhost:3000/` — `notslop.design` home
- `http://localhost:3000/about` — About page
- `http://localhost:3000/mentormysteps` — Mentor My Steps showcase page
- `http://localhost:3000/mentormysteps/design1/` — Mentor My Steps Concept 1
- `http://localhost:3000/mentormysteps/design2/` — Mentor My Steps Concept 2

### 3. Inspect, Rebuild, and Stop the Container

```bash
# Check container status and healthcheck
docker compose ps

# Follow server logs
docker compose logs -f

# Rebuild image and recreate container after code changes
docker compose up --build -d

# Stop and remove the container (keeps the built image)
docker compose down
```

---

## Local Development Inside Docker (Live Reload)

For active editing without rebuilding the image on every change — and still without installing Node.js or pnpm locally — use the development Compose file (`compose.dev.yaml`), which targets the `dev` stage in `Dockerfile` and bind-mounts your local source folders into the container:

```bash
# Stop the production container first if it is using port 3000
docker compose down

# Build the dev image and start live Vite + Node gateway on port 3000
docker compose -f compose.dev.yaml up --build
```

What updates live automatically while `compose.dev.yaml` (or `pnpm dev`) is running:
- **Marketing app edits** (`apps/marketing/src/*`) hot-reload at `http://localhost:3000/` via Vite HMR.
- **Existing Vite minisite edits** (`sites/<client>/<design>/src/*`) hot-reload at `http://localhost:3000/<client>/<design>/` via Vite HMR.
- **Static minisite edits** (`sites/mentormysteps/design1/*`, including static sites with custom `root` or `spaFallback`) automatically reload open browser tabs via dev-only Server-Sent Events (`/__notslop_events`).
- **Adding or removing a static minisite** (e.g. creating `sites/client2/concept1/index.html`) updates the open marketing portal (`/`, `/client2`) live and serves `http://localhost:3000/client2/concept1/` immediately.
- **Adding or updating a Vite minisite** (e.g. creating `sites/client2/app1/` with `package.json` and `vite.config.js` using `base: '/client2/app1/'`, or changing its `package.json` dependencies) is detected automatically — `scripts/dev.mjs` installs its scoped dependencies, waits for Vite to accept connections, and wires its proxy route live without restarting Docker. In Docker dev mode, `./sites` is mounted read-only and mirrored into the container so Linux `node_modules` stay isolated from host `node_modules`.
- **Gateway edits** (`server/*.mjs`) automatically restart the Node.js gateway process (including recovering after syntax errors) while keeping Vite dev servers running.

When to restart or rebuild dev mode:
- Restart `pnpm dev` (or `docker compose -f compose.dev.yaml restart`) if you edit `scripts/dev.mjs` itself or change `server/sites.mjs` discovery rules used by the supervisor.
- Rebuild the dev image (`docker compose -f compose.dev.yaml up --build`) when changing root or `apps/marketing` dependencies in `package.json`, or modifying `Dockerfile`.

Stop the dev container when finished:

```bash
docker compose -f compose.dev.yaml down
```

---

## Optional: Local Native Run (Without Docker)

If you have Node.js `>= 22` and `pnpm` installed locally, you can skip Docker completely during development:

```bash
pnpm install
pnpm dev          # Live Vite HMR + Node gateway at http://localhost:3000
# or production mode:
pnpm build && pnpm start
```

---

## Adding a New Client Minisite

### Static HTML/CSS/JS (zero build step)
1. Create `sites/<client>/<design>/index.html` (and optional `site.json`).
2. Visit `http://localhost:3000/<client>/<design>/` — auto-discovered immediately.

### Standalone Vite Web App
1. Create `sites/<client>/<design>/` with `package.json`, `vite.config.js` setting `base: '/<client>/<design>/'`, and `site.json` (`{ "type": "vite" }`).
2. In dev mode (`pnpm dev` or `docker compose -f compose.dev.yaml up --build`), the supervisor detects it automatically, installs its dependencies, and routes `/<client>/<design>/` live.
3. Before committing or running a production build, run `pnpm install` (to update `pnpm-lock.yaml` if needed) and `docker compose up --build` (or `pnpm build`).

---

## Deploying to a Remote Host (e.g., Railway)

This repository is ready to deploy as a single containerized web service on **Railway** (or Fly.io, Render, Cloud Run, or any Docker host):

1. **Push the repo to GitHub** (`main` branch).
2. **Create a Railway project & service** connected to the GitHub repository:
   - Railway automatically detects the root `Dockerfile` and builds the final `runner` stage (`node:24-alpine`, ~240 MB, with all Vite apps pre-built and `node_modules` stripped from `sites/`).
3. **Networking & port binding (works automatically)**:
   - Railway injects the `PORT` environment variable automatically. `server/index.mjs` listens on `process.env.PORT || 3000` and `HOST=0.0.0.0`, so no extra port configuration is required.
4. **Healthcheck**:
   - Configure Railway's healthcheck path to `/healthz` (returns HTTP `200` JSON `{ "ok": true, ... }`).
5. **Custom domain (`notslop.design`)**:
   - In Railway Service Settings → Networking → Custom Domains, add `notslop.design`.
   - Point your DNS provider (e.g., Cloudflare DNS) to the CNAME target Railway provides. Railway provisions TLS automatically.
6. **Ongoing updates**:
   - Every push to `main` (for example, adding `sites/client2/design1/`) triggers a fresh Docker build and zero-downtime deploy on Railway.
   - Optionally create a separate `dev` environment in Railway tracking a `dev` branch for staging previews before merging to `main`.
