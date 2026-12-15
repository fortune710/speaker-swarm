# Production deployment (shared VPS)

Speaker Swarm runs on a VPS shared with other projects. Public ports 80 and 443
belong to a **host-level HAProxy** that routes by hostname; this app never binds
a public port. The pattern matches the other projects on the host.

```
public :80  ──HAProxy (HTTP, Host header)──▶ 127.0.0.1:48080 ─▶ caddy :80
public :443 ──HAProxy (TCP, SNI passthrough)▶ 127.0.0.1:48443 ─▶ caddy :443
                                                    caddy ─▶ server :8787 ─▶ redis
```

- Source lives at `/root/speaker-swarm`; Compose project `speaker-swarm`
  (`compose.production.yaml`).
- Caddy terminates TLS itself and obtains its own certificate (HTTP-01 through
  HAProxy's port-80 route), so HAProxy never needs this app's certificate.
- Caddy also serves the built web app and proxies `/ws`, `/healthz`, `/rooms/*`
  and `/assets/demo.*` to the Bun signaling server. Redis is private to this
  stack (no published port) and separate from other projects' Redis.
- The loopback ports are fixed in `compose.production.yaml`, following the
  other projects on the host (trace `18080`/`18443`, keepsafe `28080`/`28443`, ghost-hands
  `38080`/`38443`).

## GitHub `production` Environment

Configuration comes from Environment **secrets** only, as in the other
projects. The VPS address is fixed in the workflow.

| Secret | Value |
| --- | --- |
| `VPS_SSH_PRIVATE_KEY` | Existing VPS deploy SSH key (sharing it across projects is fine). |
| `VPS_SSH_KNOWN_HOSTS` | Pinned host key for the VPS. |
| `JOIN_TOKEN_SECRET` | Random string that signs join links: `openssl rand -hex 32`. |
| `SITE_ADDRESS` | Public hostname only (no scheme, port or path), e.g. `swarm.example.com`. |

The desktop build workflow reads the same `SITE_ADDRESS` secret and passes it to
the web build as `VITE_SITE_ADDRESS`. A packaged desktop app is not served by
this host (its page origin is `tauri://localhost`), so without that value it has
no `/ws` to connect to and cannot build invite links. Local builds can set
`VITE_SITE_ADDRESS=swarm.example.com` the same way; `tauri dev` leaves it unset
and uses the dev server's proxy. Uploads and demo tracks from the desktop app
still need CORS on the server for that origin (not added yet).

Supply secret values through GitHub's UI or a private terminal, never as a
command argument or in a PR. `.env.example` documents the two application
values.

## First deployment

1. **HAProxy.** Stage routes for the hostname in the host's HAProxy config using
   `deploy/haproxy/speaker-swarm.cfg.example` as the template: HTTP port 80 →
   `127.0.0.1:48080` (Host match) and HTTPS port 443 → `127.0.0.1:48443`
   (SNI passthrough, no TLS termination). Keep this config outside every app's
   own configuration, validate with `haproxy -c -f`, and reload without
   dropping the other projects' traffic.
2. **DNS.** Point the hostname's A/AAAA record at the VPS.
3. **Checkout.** On the VPS: `git clone <repo> /root/speaker-swarm`, check out
   `main`, and keep it clean. It needs read access to the repo for
   `git fetch origin main` (deploy key or HTTPS token), with no prompts.
4. **Secrets.** Create the GitHub Environment secrets above.
5. **Deploy.** Merge to `main`. When CI succeeds the `Production Deployment`
   workflow runs (or start it manually from `main`). Caddy requests its
   certificate on first start, which needs the HTTP route from step 1 (already
   reloaded into the running HAProxy) and the DNS record from step 2.

## What each deploy does

The workflow (`.github/workflows/deploy.yml`) only deploys a green CI run from a
push to `main`, one at a time per VPS. On the VPS it:

1. Requires a clean checkout on `main` and fast-forwards to the CI-tested commit
   only if that commit is on `origin/main` and newer than the deployed one, so a
   re-run of an old workflow cannot roll the VPS backwards.
2. Validates `/etc/haproxy/haproxy.cfg` and that HAProxy is active. It does not
   reload HAProxy: the routes are staged and reloaded by the operator first.
3. Validates the candidate `.env.production.next` with `docker compose config`
   before replacing `.env.production` (both are git-ignored and never printed).
4. Runs `docker compose up -d --build --wait`, validates the Caddy config, and
   checks `/healthz` inside the stack and over HTTPS on `127.0.0.1:48443`
   (retrying while Caddy obtains its first certificate).
5. Records the deployed revision in `.git/speaker-swarm-deployed-revision`.
6. Runs `scripts/deploy/verify-shared-ingress.sh` from the runner to confirm the
   public HTTPS `/healthz` and the HTTP-to-HTTPS redirect through HAProxy.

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
