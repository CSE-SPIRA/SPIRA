# Deploying the server on AWS

These are the files that run the demo server at `https://api.spirademo.click` since 2026-12-02, copied unchanged from
the EC2 instance (`/opt/spira/deploy/`); `migrate.sh` holds the migration commands as they were run there. They hold no secrets: every value comes from AWS Systems Manager Parameter
Store at start. Ask the team for the values; they are never committed.

```
phone (App, release APK) ──HTTPS──▶ Caddy :443 ──▶ api :8000 (server/Dockerfile) ──▶ RDS PostgreSQL 16 + pgvector
laptop (hub, Simulator, demo shell) ──HTTPS pull──┘                                    (server DB + KB snapshot)
```

The App and the hub call out to the server; nothing calls into the home (contracts DEP-07). MQTT stays on the laptop
between the hub and the Simulator.

## What runs where

| Piece | AWS | Notes |
| --- | --- | --- |
| Server | EC2 `t4g.large` (arm64, 8 GB; BGE-M3 runs in the server), Amazon Linux 2023, Docker Compose | `compose.yml` builds `server/Dockerfile` from a checkout at `/opt/spira/SPIRA` |
| TLS | Caddy with Let's Encrypt on the same instance | `Caddyfile`: one host name, reverse proxy to `api:8000`. Ports 80 and 443 open, nothing else |
| Database | RDS PostgreSQL 16 `db.t4g.micro`, `vector` 0.8.6, private subnets, reachable only from the server's security group | One instance holds the server tables (`alembic upgrade head`) and the KB `cases` table (contracts DEP-05) |
| Name | Route 53 A record → Elastic IP | |
| Secrets and settings | Parameter Store, read by the instance role | `make-env.sh` writes `.env` (mode 600) |
| Shell access | SSM Session Manager | No SSH key, no port 22 |

## Parameter Store names

`make-env.sh` turns every parameter under `/spira/` into one `.env` line (name without the prefix):

`APP_DEMO_TOKEN`\* `CALENDAR_HMAC_KEY`\* `DATABASE_URL`\* `KB_DATABASE_URL`\* `DEMO_HOME` `DEMO_MODE` `EMBED_MODE`
`HOME_CONTEXT` `IMAGE_DIR` `KB_MODE` `KB_SAMPLE` `KB_VERSION` `LLM_PROVIDER` `LLM_MODEL` `LLM_THINKING`
`LLM_TIMEOUT_S` `LLM_VERTEX_PROJECT` `LLM_VERTEX_LOCATION` `OTHER_HOME` `TZ` — \* SecureString. Meanings are in
`server/spec.md` §3.1. With `LLM_PROVIDER=anthropic` (or `openai`, `gemini`) add `/spira/LLM_API_KEY` instead of the
Vertex pair.

Kept outside `/spira/` so they never reach the server's `.env`:

| Name | Used by |
| --- | --- |
| `/spira-admin/MASTER_DATABASE_URL`, `/spira-admin/RDS_MASTER_PASSWORD`, `/spira-admin/APP_DB_PASSWORD` | migrations and `kb-cut.sh` (the server connects as the app role in `DATABASE_URL`) |
| `/spira-admin/NEON_KB_URL` | `kb-cut.sh` (read-only KB user on Neon) |
| `/spira-files/VERTEX_SA_JSON` | with `LLM_PROVIDER=vertex`: written to `secrets/vertex.json` (mode 600), mounted read-only, `GOOGLE_APPLICATION_CREDENTIALS` points at it |

## Steps

On the instance, as root, in `/opt/spira/deploy` with the repository checked out at `/opt/spira/SPIRA`:

1. `./make-env.sh` — writes `.env` and prints the names it wrote.
2. With Vertex only: put `/spira-files/VERTEX_SA_JSON` into `secrets/vertex.json` (mode 600). With another provider,
   drop the `secrets` volume and the `environment` block from `compose.yml`.
3. `docker compose build api && ./migrate.sh` — `alembic upgrade head` as the master user, then the app role
   `spira_app` that `DATABASE_URL` uses (select, insert, update, delete only).
4. `./kb-cut.sh kb-v4` — copies the synthetic KB cases with version ≤ kb-v4 from Neon into RDS in one transaction
   (about 3 minutes, 24,779 rows on 2026-12-01). Run it again with another version to cut again; set
   `/spira/KB_VERSION` to the same version and repeat steps 1 and 5.
5. `docker compose up -d` — Caddy gets the certificate on the first start; `https://<host>/health` answers
   `{"status":"ok"}` after about 20–40 s.
6. The demo home: `docker compose exec api python scripts/demo_home.py --home dev/home.demo.yaml` writes
   `out/demo.env` (mode 600) with the household id and the hub and App keys.

To change the model (for example to Claude): set `/spira/LLM_PROVIDER`, `/spira/LLM_MODEL` and `/spira/LLM_API_KEY`,
then steps 1 and 5.

## Deploys through GitHub Actions

| What changes | Workflow | After approval |
| --- | --- | --- |
| a push to `develop` that touches `server/` or `contracts/` (or Run workflow) | `.github/workflows/deploy.yml` here, environment `aws` | checkout that commit on EC2, `make-env.sh`, build, `docker compose up -d`, health, record the commit in `/spira-deploy/SERVER_COMMIT` |
| a new `kb-vN` tag in SPIRA_KB | job `to-rds` in SPIRA_KB `pipeline.yml`, environment `rds` | `kb-cut.sh`, `/spira/KB_VERSION`, `make-env.sh`, restart the API, health |

AWS access is OpenID Connect, no stored keys. The role `spira-deploy-gha` accepts a token only from those two workflow
files, on `develop` and `main`, in those environments; it may only describe instances, run commands on the instance
tagged `Name=spira-server`, and read or write `/spira/KB_VERSION` and `/spira-deploy/SERVER_COMMIT`. These files on
EC2 (`/opt/spira/deploy/`) are a copy; a change here is copied there by hand.

Without Actions (`on-server.sh` runs one command on the instance over SSM):

```bash
export AWS_PROFILE=your-sso-profile
aws sso login --profile "$AWS_PROFILE"
deploy/aws/redeploy.sh            # or deploy/aws/redeploy.sh <commit>
```

## The laptop and the phone

- Laptop: copy the server's `out/demo.env` to `server/out/remote.env` (mode 600), add
  `SPIRA_SERVER_URL=https://<host>`, then `server/scripts/demo_remote.sh` (`--fresh` forgets the house state).
  It starts MQTT, the Simulator, the hub and the demo shell against the deployed server.
- Phone: build the release APK with `SPIRA_BASE_URL=https://<host>`, `SPIRA_PEER=server` and the household id
  (`app/README.md`); enter the App key once in the App.
- Between demo runs: the demo shell's 「새로 시작」 resets the server's demo home and the Simulator.

## Cost

About US$3 a day while running (EC2 about $2, RDS about $0.6, Elastic IP and disks the rest). Stopping the EC2
instance when no one is demoing brings it under $1 a day; the server comes back with `restart: unless-stopped`.
