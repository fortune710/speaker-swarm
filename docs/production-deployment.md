# Production deployment (shared VPS)

Speaker Swarm runs on a VPS shared with other projects. Public ports 80 and 443
belong to a **host-level HAProxy** that routes by hostname; this app never binds
a public port. The pattern matches the other projects on the host.

```
public :80  ──HAProxy (HTTP, Host header)──▶ 127.0.0.1:29080 ─▶ caddy :80
public :443 ──HAProxy (TCP, SNI passthrough)▶ 127.0.0.1:29443 ─▶ caddy :443
                                                    caddy ─▶ server :8787 ─▶ redis
```

- Source lives at `/root/speaker-swarm`; Compose project `speaker-swarm`
  (`compose.production.yaml`).
- Caddy terminates TLS itself and obtains its own certificate (HTTP-01 through
  HAProxy's port-80 route), so HAProxy never needs this app's certificate.
- Caddy also serves the built web app and proxies `/ws`, `/healthz`, `/rooms/*`
  and `/assets/demo.*` to the Bun signaling server. Redis is private to this
  stack (no published port) and separate from other projects' Redis.
- The loopback ports default to `29080`/`29443`. Pick values that do not
  collide with the other projects, and use the same values in HAProxy.

## GitHub `production` Environment

| Kind | Name | Use |
| --- | --- | --- |
| Secret | `VPS_SSH_PRIVATE_KEY` | Existing VPS deploy key (sharing it across projects is fine). |
| Secret | `VPS_SSH_KNOWN_HOSTS` | Pinned host key for the VPS. |
| Secret | `JOIN_TOKEN_SECRET` | Signs join links. `openssl rand -hex 32`. |
| Variable | `SITE_ADDRESS` | Public hostname only (no scheme/port), e.g. `swarm.example.com`. |
| Variable (optional) | `VPS_HOST` | VPS address; defaults to the shared VPS address in the workflow. |
| Variables (optional) | `HTTP_LOOPBACK_PORT`, `HTTPS_LOOPBACK_PORT`, `MAX_NODES`, `MAX_ASSET_BYTES` | Defaults: 29080, 29443, 30, 52428800. |

Supply secret values through GitHub's UI or a private terminal, never as a
command argument or in a PR.

## First deployment

1. **HAProxy.** Stage routes for the hostname in the host's HAProxy config using
   `deploy/haproxy/speaker-swarm.cfg.example` as the template: HTTP port 80 →
   `127.0.0.1:29080` (Host match) and HTTPS port 443 → `127.0.0.1:29443`
   (SNI passthrough, no TLS termination). Keep this config outside every app's
   own configuration, validate with `haproxy -c -f`, and reload without
   dropping the other projects' traffic.
2. **DNS.** Point the hostname's A/AAAA record at the VPS.
3. **Checkout.** On the VPS: `git clone <repo> /root/speaker-swarm`, check out
   `main`, and keep it clean. It needs read access to the repo for
   `git fetch origin main` (deploy key or HTTPS token), with no prompts.
4. **Environment.** Create the GitHub Environment secrets/variables above.
5. **Deploy.** Merge to `main`. When CI succeeds the `Production Deployment`
   workflow runs (or start it manually from `main`). Caddy requests its
   certificate on first start, which needs the HTTP route from step 1 and the
   DNS record from step 2 to be live. The workflow's last step polls
   `https://<SITE_ADDRESS>/healthz` and fails if the ingress is not wired.

## What each deploy does

The workflow (`.github/workflows/deploy.yml`) only deploys a green CI run from a
push to `main`, one at a time per VPS. On the VPS it:

1. Requires a clean checkout on `main` and fast-forwards to the CI-tested commit
   only if that commit is on `origin/main` and newer than the deployed one, so a
   re-run of an old workflow cannot roll the VPS backwards.
2. Validates the candidate `.env.production.next` with `docker compose config`
   before replacing `.env.production` (both are git-ignored and never printed).
3. Runs `docker compose up -d --build --wait`, validates the Caddy config, and
   checks the server's `/healthz` from inside the stack.
4. Records the deployed revision in `.git/speaker-swarm-deployed-revision`.

## Operations

```bash
cd /root/speaker-swarm
docker compose --env-file .env.production -f compose.production.yaml ps
docker compose --env-file .env.production -f compose.production.yaml logs -f server caddy
```

- **Rollback:** the workflow only moves forward. To roll back, revert the commit
  on `main` and let CI and the deploy run.
- **Certificates:** Caddy renews automatically and stores them in the
  `caddy_data` volume. Do not delete that volume (`down -v`) in production, or
  Caddy must re-issue and may hit Let's Encrypt rate limits.
- **Uploads:** stored in the `assets` volume and expire per `ASSET_TTL_MS`.
- **Scaling:** room and socket state is process-local. Run a single `server`
  instance.
