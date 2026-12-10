# Infrastructure

Shared deployment configuration and the local application stack. Application source and Dockerfiles stay in their component directories (`gateway/`, `services/identity-workspace/`, `services/task/`); `infra/compose.yaml` builds them through relative paths.

Status: The local application stack below, including the Notification service, is implemented and checked. The backend is also deployed on Oracle Cloud with public HTTPS and private internal services verified. See [Oracle Cloud deployment](../docs/oracle-deployment.md) for the actual topology, deployment verification, operational instructions and remaining limitations. Centralized logs and metrics are configured in [monitoring/](monitoring/README.md).

## What runs locally

| Service | Role | Reachable from your Mac |
|---|---|---|
| `gateway` | Nginx public entry point | `http://127.0.0.1:8080` (only published port) |
| `identity-workspace` | Identity & Workspace API (port 8000) | no, private |
| `identity-migrate` | One-off Alembic migration job | no |
| `identity-outbox` | Identity event publisher | no |
| `identity-db` | Postgres 18.7, owned by Identity | no |
| `task` | Task API (port 8001) | no, private |
| `task-db` | Postgres 17.6, owned by Task | no |
| `notification` | Notification API and event consumer (port 8002) | no, private |
| `notification-migrate` | One-off migration job | no |
| `notification-db` | Postgres 17.6, owned by Notification | no |
| `broker` | RabbitMQ 4.1 (vhost `taskmgn`, exchange `events`) | no, private |
| `broker-init` | One-off job that creates users, queues and bindings | no |

The gateway forwards `/api/v1/notifications` to `notification:8002`. Notification checks every request with Identity and consumes `notifications.v1` from the broker.

## Prerequisites

- Docker Desktop (or Docker Engine with the Compose plugin), running.
- Python 3 (only to generate local secrets).
- `curl` and `bash` (the checks).
- Port 8080 free on `127.0.0.1`, or choose another with `GATEWAY_HTTP_PORT` in `infra/.env`.

## First start

Run from the repository root.

```bash
# 1. Create infra/.env and infra/.secrets/ with random local passwords (never overwrites).
python3 infra/scripts/setup_env.py

# 2. Check the configuration.
docker compose -f infra/compose.yaml config --quiet && echo "CONFIG VALID"

# 3. Build and start everything; waits until every service is healthy.
docker compose -f infra/compose.yaml up -d --build --wait

# 4. Look at the result.
docker compose -f infra/compose.yaml ps
curl -i http://127.0.0.1:8080/healthz
```

`identity-migrate` and `broker-init` are one-off jobs and show as `exited (0)` in `ps -a`; that is normal.

## Everyday commands

```bash
# Status
docker compose -f infra/compose.yaml ps -a

# Logs (all services, or one; Ctrl+C stops following)
docker compose -f infra/compose.yaml logs -f --tail=100
docker compose -f infra/compose.yaml logs -f task

# Restart one service
docker compose -f infra/compose.yaml restart task

# Rebuild and restart after code changes
docker compose -f infra/compose.yaml up -d --build --wait
```

## Stop and start (keeps your data)

```bash
docker compose -f infra/compose.yaml down           # stops and removes containers and networks
docker compose -f infra/compose.yaml up -d --wait   # starts again with the same data
```

`down` does **not** delete data. The databases and broker live in named volumes (`taskmgn_identity-db-data`, `taskmgn_task-db-data`, `taskmgn_notification-db-data`, `taskmgn_broker-data`) that survive `down`, `stop` and restarts.

## Deliberate data reset (destructive)

This deletes all three volumes: both databases and every queued message. Use it only when you want a clean slate.

```bash
docker compose -f infra/compose.yaml down -v
docker compose -f infra/compose.yaml up -d --build --wait
```

Keep `infra/.secrets/` and `infra/.env` through a reset unless you want new passwords; both are recreated or reused consistently because the stack starts from empty volumes.

## Configuration and secrets

- `infra/.env.example` lists every variable with placeholder values. It is the only env file in Git.
- `infra/.env` and `infra/.secrets/` hold real values, are created by `setup_env.py` and are ignored by Git. Never commit them.
- Passwords and service keys are random per machine. Task and Notification have distinct service keys; only Task may ask Identity for workspace access.
- `GATEWAY_HTTP_PORT` changes the gateway's host port (default 8080).
- `CORS_ALLOWED_ORIGINS` (gateway) and `IDENTITY_ALLOWED_ORIGINS` (Identity) default to the frontend dev origins `http://localhost:5173` and `http://127.0.0.1:5173`.
- `IDENTITY_GOOGLE_CLIENT_ID` is a public OAuth client ID, not a secret. Empty means the sign-in endpoints answer 503.

Only the gateway publishes a port. Databases and the broker publish none, so they never clash with a Postgres or RabbitMQ already running on your computer (for example Postgres on 5432).

## Private networking

| Network | Members | Notes |
|---|---|---|
| `backend` | gateway, identity-workspace, task, notification | service-to-service HTTP; Identity needs outbound access to Google |
| `identity-data` | identity-workspace, identity-migrate, identity-outbox, identity-db | internal, no outside traffic |
| `task-data` | task, task-db | internal |
| `notification-data` | notification, notification-migrate, notification-db | internal |
| `messaging` | broker, broker-init, identity-outbox, task, notification | internal; the broker has no published ports, so its management UI is private |

The gateway returns 404 for `/health/*`, `/metrics`, `/actuator/*` and `/internal/*`, so internal APIs and operational endpoints are not public. Identity cannot reach Task's database, Task cannot reach Identity's database, and the Identity API (not its outbox worker) cannot reach the broker.

Health checks follow the contract: `/health/live` shows the process is up; `/health/ready` depends on the service's own database (and, for Task, on Identity being ready). **Readiness does not depend on the broker**: events wait in each service's outbox and are published when the broker is back.

## Integration checks

Run with the stack up.

```bash
# Read-only: gateway access, private paths, health probes, network isolation.
bash infra/scripts/check.sh

# Also stops and starts things: broker outage, Identity database outage,
# service restarts, and a full down/up that must keep database and broker data.
bash infra/scripts/check.sh --lifecycle

# Event routing with the real publishers and broker.
bash infra/scripts/check-events.sh

# Same, plus a broker outage: events must stay pending, readiness must stay 200,
# and the events must arrive after the broker returns.
bash infra/scripts/check-events.sh --outage

# Deployment automation: deploy each service by digest, refuse a tag, roll back a
# deliberately broken image. Needs the stack built locally (up --build); uses a
# throwaway registry on 127.0.0.1:5055 (set REGISTRY_PORT to change it).
bash infra/scripts/check-deploy.sh

# Backup of the three databases and the broker configuration, then a restore into
# throw-away containers that is compared with the live data (see "Backup and restore").
python3 infra/scripts/backup_restore.py drill
```

Each prints `PASS`/`FAIL` per check and exits 0 only if everything passed. They put back anything they stopped and remove the test events they create. The same checks run in CI (`.github/workflows/infra.yml`).

## Deploying a tested image

`infra/scripts/deploy.sh` updates **one** service from an image that already passed its tests. It is what runs on the backend host; it also works on your computer.

```bash
bash infra/scripts/deploy.sh deploy gateway ghcr.io/<owner>/<repo>/gateway@sha256:<digest>
bash infra/scripts/deploy.sh config init  # infer and save ghcr.io/owner/repository from origin
bash infra/scripts/deploy.sh latest all   # resolve the configured tag to digests, then deploy
bash infra/scripts/deploy.sh status      # recorded, previous and running image per service
bash infra/scripts/deploy.sh rollback gateway
bash infra/scripts/deploy.sh start       # start or refresh everything from the recorded images
```

`config init` stores the inferred image namespace and the default lookup tag (`main`) in
`infra/.deploy/registry.env`, which is ignored by Git. Run it once on each deployment host.
Use `config show` to inspect it or `config tag <tag>` to change the lookup tag. The latest
command supports `gateway`, `identity-workspace`, `task`, `notification`, or `all`.

```bash
bash infra/scripts/deploy.sh latest task
bash infra/scripts/deploy.sh latest all
```

`latest` resolves the configured mutable tag through GHCR, then passes the resulting
immutable digest through the regular pull, health-check and rollback flow. The exact
digest remains recorded in `infra/.deploy/images.env`. GHCR authentication is still
required for private packages. With `all`, every image digest is resolved before any
service is changed; it then starts the databases and broker, initializes the broker
topology, and deploys services in dependency order. The stateful containers use named
volumes, which are preserved. It also recreates an application container when its saved
digest matches but the container is missing or stopped. A single-service `latest`
deployment assumes its runtime dependencies are already running. Since each service's
`main` tag advances independently, those images can come from different commits; use
matching `sha-<commit>` tags (or a release manifest) when a coordinated release is needed.

Services: `gateway`, `identity-workspace`, `task`, `notification`.

What it guarantees:

- **Immutable deployment refs.** `deploy` refuses a mutable tag; its reference must end in `@sha256:<64 hex digits>`. `latest` resolves the configured tag to that immutable digest before deployment. An image that cannot be pulled changes nothing.
- **One service at a time.** Only that service's containers are replaced. The other services, both databases and the broker keep running and keep their data.
- **Health gate and automatic rollback.** After the swap the service must become healthy (gateway answers and still reaches Identity; Identity and Task report `/health/ready` 200). If not, the previous image is restored and the command exits non-zero (`1` = rolled back, `2` = nothing changed or the rollback itself failed and needs a person).
- **Traceable.** The recorded and previous image of each service, and a log of every deployment and rollback, are kept in `infra/.deploy/` (ignored by Git).
- **Secrets stay out of the images and out of Git.** They come from `infra/.env` and `infra/.secrets/` on the host and are never printed.

**Migration order and rollback limits.** For Identity, the migration job (`alembic upgrade head`) runs with the *new* image **before** the old Identity container is replaced; a failed migration stops the deployment and leaves the running service in place. Notification works the same way: `notification-migrate` runs with the new image first. Task applies its own Flyway migrations when it starts. Migrations are **not** reversed by a rollback: it only returns to the previous image. That is safe only while the previous version works with the migrated schema, so schema changes must be backward compatible for one release (add before you use, remove only after nothing reads it). A migration that is not compatible needs a database restore or a forward fix, not `rollback`.

On a deployment host always use `deploy.sh`, never `docker compose up --build`: a plain `up` does not know the recorded digests and would fall back to a local build.

### Publishing and deploying through GitHub

1. **Images.** On every push to `main`, after a service's own tests pass, its workflow publishes `ghcr.io/<owner>/<repo>/<service>:sha-<commit>` with the label `org.opencontainers.image.revision`. Identity, Gateway, Task and Notification do this. Gateway, Task and Notification are built for amd64 and arm64. Identity is built and smoke-tested on GitHub's Arm64 runner, so its published image is compatible with the Arm Oracle VM. The "Deploy service" workflow offers gateway, identity-workspace, task and notification.
2. **Run "Deploy service"** (Actions tab, manual). Choose the service and paste the image **digest** reference. The workflow first checks that the image belongs to this repository, that its source commit is on `main`, and that the service's required checks succeeded on that commit. If any check is missing or failed, nothing is deployed.
3. **Then it connects to the host** over SSH and runs `deploy.sh`.

One-time setup by the repository owner (nothing below is stored in Git):

| What | Where |
|---|---|
| Environment named `production` (optionally with required reviewers) | Settings, Environments |
| Secrets `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` (output of `ssh-keyscan <host>`) | that environment |
| Variable `DEPLOY_PATH` (the repository checkout on the host) | that environment |
| On the host: clone the repository, run `python3 infra/scripts/setup_env.py`, and `docker login ghcr.io` with a read-only package token | the backend host |

The Oracle backend host is now provisioned and running. The GitHub deployment workflow still requires the production Environment secrets and variables to be configured and its deployment path to be verified against the live host. See [Oracle Cloud deployment](../docs/oracle-deployment.md).
The deployment logic itself is proven by `infra/scripts/check-deploy.sh` (see above), which runs in CI.

## Sign-in and session checks (manual)

These need a Google client ID, so they are not automated.

1. Ask the teammate who owns the Google setup for the client ID, and make sure `http://localhost:5173` is an authorized JavaScript origin for it.
2. Put it in `infra/.env` as `IDENTITY_GOOGLE_CLIENT_ID=<client id>`, then apply it: `docker compose -f infra/compose.yaml up -d --wait`.
3. Run the frontend on `http://localhost:5173` pointing at `http://127.0.0.1:8080`, and sign in with Google.
4. Check through the gateway, using the access token the sign-in returns:

```bash
TOKEN=<access_token>
curl -i -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8080/api/v1/me                    # 200, your profile
curl -i -X POST -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8080/api/v1/auth/logout   # session ends
curl -i -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8080/api/v1/me                    # 401 after logout
```

Creating a workspace and opening its Task boards with a token exercises Task's call to Identity for membership.

## Incomplete integrations

Recorded explicitly, as the issue requires. Completed deployment and verification work is distinguished from remaining limitations.

| Integration | State | Effect |
|---|---|---|
| Task's cleanup consumer | Not enabled in Compose | `task-cleanup.v1` events reach the queue (checked) but are not acted on. Notification consumes `notifications.v1` (checked). |
| Sign-in and session/workspace checks | Manual; full production flow pending | Requires a real Google client ID and browser sign-in. The authenticated production workflow has not been verified and is not run in CI. |
| Events created through public APIs | Not automated | `check-events.sh` writes events into the outboxes with the contract's example payloads because creating them through the APIs requires Google sign-in. |
| Deployment to the Oracle VM | Deployed; GitHub deployment workflow still requires verification | The Oracle VM is provisioned and running. The production checkout is synchronized with `main` at `06a619d`. Public HTTPS and backend health have been verified. The GitHub SSH deployment workflow still needs verification against the live host. See [Oracle Cloud deployment](../docs/oracle-deployment.md). |
| Task image publishing | Not done | Task's workflow does not publish to the registry, so Task cannot be deployed through GitHub yet. The deployment script works with any supplied digest. |
| Scheduled and off-VM backups; full disaster-recovery rehearsal | Partially verified | An Oracle VM backup and restore drill passed 53 checks with 0 failures on 28 November 2026. Restore verification used throw-away containers; live containers were only read. Scheduled backups, off-VM copies and a full recovery rehearsal remain pending. |
| Public HTTPS, certificates | Configured and verified on Oracle VM | Caddy provides public HTTPS using Let's Encrypt. HTTP redirects to HTTPS, and the gateway health endpoint returned HTTP 200. |
| Private service networking and persistent storage | Configured and partially verified | Database and broker ports are not publicly exposed. Persistent volume mounts were verified for all databases and RabbitMQ. The Task database container restarted successfully; restart-and-data verification for every stateful service remains pending. |
| ARM64 image compatibility | Verified on Oracle VM | All deployed application, database, broker and broker-init images were verified as ARM64-compatible. |
| Oracle account and capacity decision | Resolved; cost monitoring remains necessary | The team initially encountered an A1 Flex out-of-host-capacity error. The team leader upgraded the tenancy to Pay As You Go. The deployed VM uses `VM.Standard.A1.Flex` with 2 OCPU, 12 GB RAM and a 100 GB boot volume. Monitor actual charges through Oracle Cost Analysis; do not assume the deployment is cost-free. |
| Frontend origin and CORS | Pending frontend deployment | The frontend origin has not yet been configured because the frontend is not deployed. Browser-based integration remains pending. |
| Centralized logs and metrics | Configured, not deployed | Configuration and checks are in [monitoring/](monitoring/README.md); running it next to the live stack remains tracked by issue #34. |

## Backup and restore

Tool: `python3 infra/scripts/backup_restore.py` (standard library only; the stack must be running).

| Command | What it does |
| --- | --- |
| `backup` | Writes a backup set to `infra/.backups/<UTC timestamp>/` |
| `verify [DIR]` | Restores a backup set into throw-away containers and compares it with the manifest (newest set by default) |
| `drill` | Writes a marker row into each live database, runs `backup` and `verify`, checks the marker survived, then removes it from the live databases |

### Scope

| State | Backed up | How | Not backed up |
| --- | --- | --- | --- |
| Identity database | Yes | `pg_dump` custom format | |
| Task database | Yes | `pg_dump` custom format | |
| Notification database | Yes | `pg_dump` custom format | |
| Broker configuration | Yes | `rabbitmqctl export_definitions`: exchanges, queues, bindings, users and permissions | Messages waiting in queues, including the `.dlq` queues. See the limit below. |
| Configuration and secrets | **No** | | `infra/.env` and `infra/.secrets/` are never written into a backup. Keep them in a password manager or secret store. Without them a restored database cannot be used. |
| Logs and metrics (monitoring) | **No** | | Loki keeps 7 days of logs and Prometheus 15 days of metrics; they are diagnostic data and can be rebuilt by running the stack. |

**Limit: queued messages are not backed up.** An event still waiting in a service's outbox is inside that service's database backup and is published after a restore. A message the broker has already accepted but that nobody has consumed yet is **lost** if the broker's volume is lost. Dead letters are replayed by an operator with `infra/broker/scripts/replay_dead_letters.py` (see [broker/README.md](broker/README.md)); they are not recovered from a backup.

Each set contains one `<service>.dump` per database, `broker-definitions.json` and `manifest.json` (the image used, a checksum of every file, the exact row count of every table, and the broker's queues, users and permissions). A set contains broker credentials, so it is written with private permissions (`0700` folder, `0600` files) and `infra/.backups/` is ignored by Git. Treat it as a secret and never commit it.

### Retention and storage

- **Frequency:** daily, and before every deployment that changes a service or its migrations.
- **Keep:** daily sets for 14 days; delete older ones.
- **Storage:** the VM's disk holds the working copy. Also copy each set **off the VM** (your computer or object storage), because a lost VM takes its disk with it. Copying off the VM is not automated yet.
- **Scheduling on the VM (example, not set up yet):**
  ```cron
  0 3 * * * cd /opt/taskmgn && python3 infra/scripts/backup_restore.py backup && find infra/.backups -mindepth 1 -maxdepth 1 -mtime +14 -exec rm -rf {} +
  ```
  The `&&` means old sets are deleted only after a new backup succeeded.

### Proving a restore (no live data is replaced)

```sh
python3 infra/scripts/backup_restore.py drill
```

For each database it starts a throw-away container of the same image **with no network and no published ports**, restores the dump, and checks that:
1. the dump matches its recorded checksum,
2. `pg_restore` finishes without errors,
3. the same tables exist and **every table has exactly the recorded row count**,
4. the marker row written just before the backup is present.

For the broker, a throw-away RabbitMQ (on an internal network with no route out and no published ports) imports the definitions, and every queue, every user and every permission must come back; the new container's own default account is allowed, nothing else. It then removes all throw-away containers and exits non-zero if any check fails. Live containers and volumes are only read. The same drill runs in CI. Save the output as demonstration evidence.

### Restoring for real (disaster recovery)

Do this into a **freshly initialized** stack so each service's own start-up scripts create its database roles and privileges first.

1. Get the secrets back into `infra/.env` and `infra/.secrets/` from your secret store.
2. Start a clean stack. This deletes all data, so do it only for a real recovery: `docker compose -f infra/compose.yaml down --volumes`, then `docker compose -f infra/compose.yaml up -d --build --wait` (on the deployment host, `bash infra/scripts/deploy.sh start` instead, which uses the recorded image digests).
3. Stop the services that use the databases: `docker compose -f infra/compose.yaml stop gateway identity-workspace identity-outbox task notification`.
4. Restore each database, reading the dump from your backup set (repeat for `task-db` / `task.dump` and `notification-db` / `notification.dump`):
   ```sh
   docker compose -f infra/compose.yaml exec -T identity-db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner --no-privileges' < infra/.backups/<set>/identity.dump
   ```
5. Broker topology normally needs no restore: `broker-init` recreates it on start. To restore its users and permissions exactly, import `broker-definitions.json` with `rabbitmqctl import_definitions`.
6. Start everything again (`docker compose -f infra/compose.yaml up -d --wait`) and run `bash infra/scripts/check.sh`.

Known limit: the restore uses `--no-privileges`, so if a service reports permission errors on its tables after a restore, re-apply its database grants as described in that service's setup documentation (for Identity, `services/identity-workspace/docs/database-setup.md`). The throw-away restore above is proven; a full recovery into a live stack has **not** been rehearsed yet. Rehearse it once on the deployed VM and record the result.

## Troubleshooting

- `identity-migrate` fails with `password authentication failed for user identity_app`: the Identity database was first created without its app role. Run the deliberate reset above. (`identity-db` copies Identity's init script through `infra/identity-db/init-wrapper.sh` so it also runs on Docker Desktop for Mac.)
- `port is already allocated` on 8080: set `GATEWAY_HTTP_PORT` in `infra/.env` and run `up -d --wait` again.
- Build fails with `no such host`: a temporary network problem; run the build again.

## Broker

Broker configuration, users, queues and retry/dead-letter behavior are documented in [broker/README.md](broker/README.md). Backup of the shared stack, including the broker configuration, is in "Backup and restore" above. The stack above uses the same configuration files with no published ports.

## Deployment architecture and remaining requirements

The Oracle backend deployment is now running. Public HTTPS, private service networking, persistent storage, ARM64 image compatibility and backup restoration have been verified. Remaining cloud integration and operational gaps are tracked in [Oracle Cloud deployment](../docs/oracle-deployment.md).

- Separate service-owned databases and persistent storage, even when sharing one VM.
- Private service/database/broker networking and a public HTTPS gateway.
- Durable event delivery with the queue/retry/dead-letter behavior in the [event contract](../api_contracts/events/README.md).
- Centralized logs and metrics with request/event correlation.
- Environment-based secrets, backups/restore steps, health checks and independently deployable images.
- ARM64-compatible images if Oracle ARM VMs are used.

For Identity's private checks, follow the [network/secret handoff](../services/identity-workspace/docs/private-access-apis.md#gateway-and-infrastructure-handoff). Keep Identity ports private and run its boundary verifier from a trusted runner after the real gateway is deployed; The Identity private-access boundary still requires verification from a trusted runner against the deployed gateway. See the Oracle deployment documentation for the remaining verification status.
