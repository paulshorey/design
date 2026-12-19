# Design on Railway

Project **Design** (`8804e6de-20bb-4127-a2fa-6357675a2677`) lives in
**my workspace** (`c64d0999-e00c-4c52-bbd4-2614210e3758`) and hosts the
`noslop.design` path-based multi-site gateway (`design` service,
`614794a0-243f-4fc4-b5a3-7e271128d165`).

| Environment | Git branch | Generated Domain | Environment ID |
| --- | --- | --- | --- |
| dev | `main` | `design-dev-39b0e7b8.up.railway.app` | `1f410bba-8e4c-43d8-ae53-674a1668bc27` |
| production | `prod` | `design-production-74ac44f4.up.railway.app` | `551eb98c-1d30-4dc6-9f69-5524d363b167` |

The whole-project `.railway/railway.ts` definition owns the `design` service configuration.
Project and environment ID guards prevent accidental applies to another project or environment.
Railway-generated `*.up.railway.app` domains are managed outside IaC until custom domains
(e.g. `dev.noslop.design` and `noslop.design`) are registered via `railway domain` and adopted here.

## Applied settings

- **Builder**: `DOCKERFILE` (`Dockerfile` final `runner` stage on `node:24-alpine`).
- **Runtime**: `node server/index.mjs` listening on `0.0.0.0:$PORT` (`PORT=3000`).
- **Healthcheck**: `/healthz` with a 30-second timeout and up to 5 restart retries.
- **Replicas**: 1 persistent replica per environment.

## Local plan/apply

The SDK is pinned in `pnpm-lock.yaml`; the CLI version is pinned in `.railway/cli-version`.
On Paul's Mac, use the workspace token `RAILWAY_API_TOKEN` from `~/.secrets.sh` inside a clean
Bash shell, with `RAILWAY_TOKEN` unset:

```sh
pnpm install --frozen-lockfile
pnpm run railway:config:check
bash --noprofile --norc -c '
  set -e
  unset RAILWAY_API_TOKEN RAILWAY_TOKEN
  source "$HOME/.secrets.sh" >/dev/null 2>&1
  unset RAILWAY_TOKEN
  test -n "${RAILWAY_API_TOKEN:-}" || exit 1
  export RAILWAY_API_TOKEN
  export RAILWAY_PROJECT_ID=8804e6de-20bb-4127-a2fa-6357675a2677
  export RAILWAY_ENVIRONMENT_ID=1f410bba-8e4c-43d8-ae53-674a1668bc27
  pnpm run railway:config:plan
  pnpm run railway:config:apply
  railway config plan --file .railway/railway.ts --detailed-exit-code
'
```

Swap `RAILWAY_ENVIRONMENT_ID` to `551eb98c-1d30-4dc6-9f69-5524d363b167` for `production`.

## GitHub deployment flow

Railway's GitHub source integration deploys `main` to `dev` and `prod` to `production`.
`.github/workflows/railway.yml` plans same-repository PRs and applies saved plans on pushes
to `main` and `prod` using environment-scoped project tokens stored in GitHub Actions secrets
`RAILWAY_TOKEN_DEV` and `RAILWAY_TOKEN_PRODUCTION`.

To promote `dev` (`main`) to `production` (`prod`):

```sh
git fetch origin
git switch prod
git merge --ff-only origin/main
git push origin prod
```
