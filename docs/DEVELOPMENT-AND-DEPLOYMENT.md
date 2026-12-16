# RUSYS development and deployment

## Local development

Use the Node.js and pnpm versions specified in [package.json](../package.json).

```sh
pnpm install
pnpm config
pnpm dev
```

Local configuration is read from `.env.local`. Set `PORT=3021` for `http://localhost:3021` and `DB` to a MongoDB
connection URI. Use a replica set for stock transactions. Keep credentials out of Git.

When updating an existing local catalog, stop the development server and check the schema using the database selected by
the `DB` URI in `.env.local`.

```sh
pnpm exec dotenv -e .env.local -- node --import tsx scripts/migrate-catalog.ts check
```

If the result is `pending`, apply the migration before starting the development server again.

```sh
pnpm exec dotenv -e .env.local -- node --import tsx scripts/migrate-catalog.ts apply
```

| Command              | Purpose                                          |
| -------------------- | ------------------------------------------------ |
| `pnpm config`        | Configure the repository's Git hooks             |
| `pnpm dev`           | Start the Next.js development server             |
| `pnpm build`         | Build the production application                 |
| `pnpm start`         | Run a production build                           |
| `pnpm format`        | Format files with Prettier                       |
| `pnpm format:check`  | Check formatting                                 |
| `pnpm lint:ts`       | Run TypeScript checks                            |
| `pnpm lint:es`       | Run ESLint                                       |
| `pnpm lint:styles`   | Run Stylelint on CSS                             |
| `pnpm lint`          | Run all four static checks sequentially          |
| `pnpm test`          | Run Vitest                                       |
| `pnpm test:coverage` | Run Vitest with coverage                         |
| `pnpm test:e2e`      | Run critical Playwright flows (`@critical`)      |
| `pnpm test:a11y`     | Run Playwright axe accessibility scans           |
| `pnpm test:browser`  | Run layout and visual tests together             |
| `pnpm test:layout`   | Run fixture-based browser layout tests           |
| `pnpm test:visual`   | Run Vitest Browser Mode `*.snap.tsx` tests       |
| `pnpm check`         | Run lint and unit tests                          |
| `pnpm check:all`     | Run lint, coverage, browser, E2E, and axe checks |
| `pnpm assets`        | Generate and optimize PWA assets                 |

Production builds need access to Google Fonts. Next.js self-hosts the resulting Noto font assets.

```sh
pnpm exec playwright install chromium webkit
pnpm test:e2e:chromium src/features/groups/GroupsPage.spec.ts
pnpm test:layout
pnpm test:a11y
```

See [test specifications](../src/tests/SPECS.md) for project selection and fixture requirements.

## Continuous integration

The [CI workflow](../.github/workflows/ci.yml) runs on pushes and pull requests to `main`.

| Job        | Checks                                                 |
| ---------- | ------------------------------------------------------ |
| Lint       | Prettier, TypeScript, ESLint, and Stylelint            |
| Build      | Production build and Vitest coverage                   |
| Browser    | Layout tests, critical Playwright flows, and axe scans |
| Lighthouse | Accessibility scores on configured routes              |
| Visual     | Chromium and WebKit screenshot comparisons             |

Lint failures cancel the browser, Lighthouse, and visual jobs. Build and coverage run independently.

## Deployment targets

The Docker deployment uses Node.js, a MongoDB replica set, persistent image storage, and outbound HTTPS for Google
authentication. When using a different runtime, verify support for Node.js APIs, the MongoDB driver, Sharp, persistent
storage, and OpenTelemetry.

## Deployment and rollback

The production image is built from [docker/Dockerfile](../docker/Dockerfile).
[docker/compose.yaml](../docker/compose.yaml) defines a MongoDB replica set, blue and green application containers, an
Nginx gateway, and separate Alloy services for monitoring and traces. Both application containers share the MongoDB
service and image directory. The Docker build uses BuildKit cache mounts for the pnpm store and Turbopack cache. The
runtime image contains the standalone Next.js server, static files, public assets, and the catalog migration command.

Create `.env.deploy.local` on the workstation:

```dotenv
DEPLOY_USER=deploy
DEPLOY_HOST=app.example.com
DEPLOY_PORT=22
DEPLOY_PATH=/srv/rusys
```

Install SSH and rsync on the workstation. On the server, provision Docker Compose, MongoDB, persistent image storage,
the Compose `.env`, and a running `rusys-gateway`.

```sh
pnpm deploy
```

The command runs `pnpm check`, uploads the build sources, and builds the inactive slot. The candidate image checks the
stored catalog schema before the deployment switches traffic. When the schema is current, the script waits for the
candidate's health check and loopback readiness endpoint, switches the gateway, and stops the previous container after
the old Nginx workers exit. The gateway blocks external access to the readiness endpoint. If the worker drain exceeds
six minutes, the script reports failure and leaves the previous container running.

When the candidate requires a catalog migration, the gateway serves an uncached **Updating** screen and rejects
application requests. The script waits for the old Nginx workers to exit and stops both application containers before
running the migration. It starts the candidate and resumes traffic after migration and readiness succeed. The
maintenance screen checks the gateway regularly and reloads when the status changes. Tabs already displaying the old
application see the maintenance screen on navigation or reload.

If the first maintenance attempt cannot drain the old workers, the script attempts to restore the original route and
leaves both containers as they were. A migration failure or an interruption that leaves the gateway in maintenance keeps
application traffic blocked. A caught failure displays **Update failed**. After diagnosing the error, run
`pnpm deploy:run` again to resume the window. The candidate checks the stored schema again, so a retry after the
migration committed skips the migration and proceeds to startup and readiness.

### Monitoring integrations

Set the following variables in the server-side Compose `.env`.

| Configuration                                           | Purpose                                                              |
| ------------------------------------------------------- | -------------------------------------------------------------------- |
| `GC_METRICS_URL`, `GC_METRICS_USER`, `GC_METRICS_TOKEN` | Metrics destination and scoped write credentials                     |
| `GC_LOKI_URL`, `GC_LOKI_USER`, `GC_LOKI_TOKEN`          | Log destination and scoped write credentials                         |
| `GC_OTLP_ENDPOINT`, `GC_OTLP_USER`, `GC_OTLP_TOKEN`     | Trace destination and scoped write credentials                       |
| `DB_MONITORING_URI`                                     | Dedicated database monitoring identity                               |
| `DOCKER_ROOT_DIR`                                       | Docker data directory for the supplied container metrics integration |

cAdvisor uses privileged access and host filesystem mounts. Alloy uses Docker discovery. See the
[monitoring guides](monitoring/MONITORING.md) for collector setup and verification queries.

### Rollback

Run the rollback command from the workstation.

```sh
pnpm deploy:rollback
```

The script checks the schema versions of the two containers, starts the existing previous container if needed, and
checks schema compatibility and readiness before switching the gateway. A maintenance window or an incompatible catalog
schema blocks rollback.

### Automatic production releases

CI deploys a push to `main` after all checks pass and the package version changes. The package version script updates
the Compose `APP_VERSION` build argument. CI runs `pnpm deploy:run`, which connects to the server over SSH.

Create a GitHub Actions environment named `production` in the repository settings. Restrict its deployment branches to
`main`. Add these environment settings:

| Name                     | Type     | Value                                        |
| ------------------------ | -------- | -------------------------------------------- |
| `DEPLOY_SSH_PRIVATE_KEY` | Secret   | Private SSH key for the deployment user      |
| `DEPLOY_SSH_KNOWN_HOSTS` | Secret   | Verified SSH host key entry for the server   |
| `DEPLOY_USER`            | Variable | SSH user                                     |
| `DEPLOY_HOST`            | Variable | SSH host                                     |
| `DEPLOY_PORT`            | Variable | SSH port; optional, defaults to `22`         |
| `DEPLOY_PATH`            | Variable | Existing application directory on the server |

The SSH user needs access to the application directory and Docker on the server. The server keeps its own `.env` for
Compose; do not upload it or add it to Git. Verify the host key out of band before saving `DEPLOY_SSH_KNOWN_HOSTS`;
include `[host]:port` for a nonstandard SSH port. Environment secrets become available only to the deployment job.
Required reviewers can be added when releases need a manual approval, but leave them unset for fully automatic
deployment.
