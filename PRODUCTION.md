# Continuum production guide

This document replaces the missing deployment notes previously linked from the README. It covers local run, production deploy, and the security decisions behind the current defaults.

## Decisions

- TLS certificates and private keys live in `certs/` and are not source-controlled. If a real key was ever committed, rotate it. Git history still contains previously tracked PEMs until those objects are purged separately.
- Origins must be public HTTP(S) endpoints. Loopback, RFC1918, CGNAT, link-local, unique-local IPv6, and cloud metadata addresses are rejected when a domain is saved and again at fetch time after DNS resolution. Continuum then connects to the resolved address to reduce DNS rebinding risk.
- Local development may set `ALLOW_PRIVATE_ORIGINS=true`. Production ignores that flag.
- Administrator login uses `ADMIN_EMAIL_ALLOWLIST`, email OTP, and optional Google OAuth. `ADMIN_USER` / `ADMIN_PASS` are unused.
- OTP send and verify are rate-limited. Repeated verify failures lock that email for 15 minutes. Send responses do not reveal whether an email is allowlisted.
- Production Compose keeps Redis on the internal network, binds Grafana and Prometheus UIs to localhost, and requires `GRAFANA_PASSWORD`.
- Image optimization refuses oversized Sharp inputs by byte length and pixel count.

## Local run

Requirements: Node.js 22+, optional Redis.

```bash
cp .env.example .env
# set SESSION_SECRET, ADMIN_EMAIL_ALLOWLIST, and ALLOW_PRIVATE_ORIGINS=true if the origin is local
npm ci
npm run typecheck
npm test
npm run dev
```

The process listens on `PORT` (default 4000 in `.env.example`, 5000 in Compose). Open `/login` and use an allowlisted email. Without SMTP, development logs the OTP.

Docker (local):

```bash
docker compose up --build
```

Local Compose binds Redis to `127.0.0.1:6379` and uses development auth environment variables.

## Production deploy

1. Copy `.env.production.example` to `.env.production` and fill in secrets. Generate `SESSION_SECRET` with `openssl rand -hex 32`.
2. Set `GRAFANA_PASSWORD` in the environment used by Compose.
3. Mount real certificates into the `certs` volume if Continuum terminates TLS. Prefer terminating TLS at Caddy or another reverse proxy.
4. Point DNS at the host, then replace `your-domain.com` in `Caddyfile`.
5. Start the stack:

```bash
export GRAFANA_PASSWORD='a-strong-password'
docker compose -f docker-compose.production.yml up -d --build
docker compose -f docker-compose.production.yml --profile proxy --profile monitoring up -d
```

6. Confirm `GET /health` and sign in at `/login`.
7. Add tenant domains whose origins are public hostnames, not private IPs.

Prometheus scrapes `continuum:9090` on the Compose network. Grafana is available at `http://127.0.0.1:3000`. Redis is not published.

## Certificate hygiene

```bash
git rm --cached -r certs
```

That command stops tracking without deleting local files. After this change is committed, rotate any key that appeared in git history.

## Remaining operational work

- History rewrite / secret scanning if this repository was ever public with real keys
- Redis AUTH in production
- Off-host backups of domain config and certificates
