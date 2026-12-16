import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { CATALOG_SCHEMA_VERSION } from '../src/common/catalog';

interface DeployConfig {
    serverUser?: string;
    serverHost?: string;
    serverPort?: string;
    remotePath?: string;
}

function getConfig(config?: DeployConfig): Required<DeployConfig> {
    const {
        serverUser = process.env.DEPLOY_USER,
        serverHost = process.env.DEPLOY_HOST,
        serverPort = process.env.DEPLOY_PORT ?? '22',
        remotePath = process.env.DEPLOY_PATH,
    } = config || {};

    if (!serverUser || !serverHost || !remotePath) {
        throw new Error('DEPLOY_USER, DEPLOY_HOST and DEPLOY_PATH must be set.');
    }

    return { serverUser, serverHost, serverPort, remotePath };
}

function shellQuote(value: string): string {
    return `'${value.replaceAll("'", "'\\''")}'`;
}

function createConnection(config: Required<DeployConfig>) {
    const { serverUser, serverHost, serverPort, remotePath } = config;
    const address = `${serverUser}@${serverHost}`;
    const root = path.resolve(process.cwd());
    const remoteHeader = `set -eu
cd ${shellQuote(remotePath)}
`;

    return {
        remote(script: string, streamOutput = false) {
            return execFileSync('ssh', ['-p', serverPort, address, 'sh', '-s'], {
                input: remoteHeader + script,
                encoding: 'utf8',
                stdio: ['pipe', streamOutput ? 'inherit' : 'pipe', 'inherit'],
            });
        },
        upload(destination: string, sources: string[], options: string[] = []) {
            execFileSync(
                'rsync',
                [
                    '-avz',
                    '--checksum',
                    '-e',
                    `ssh -p ${serverPort}`,
                    ...options,
                    ...sources.map((source) => {
                        const absolutePath = path.resolve(root, source);

                        return source.endsWith('/') ? `${absolutePath}/` : absolutePath;
                    }),
                    `${address}:${remotePath}/${destination}`,
                ],
                { stdio: 'inherit' }
            );
        },
    };
}

type Connection = ReturnType<typeof createConnection>;
type Slot = 'blue' | 'green';
type MaintenanceState = 'updating' | 'failed';
type GatewayTarget = { slot: Slot; maintenance?: MaintenanceState };

const compose = 'docker compose --env-file .env -f docker/compose.yaml';

const requiredBuildSources = [
    'src',
    'public',
    'docker',
    'docker/Dockerfile',
    'docker/backup/Dockerfile',
    'scripts/backup/run.sh',
    'scripts/backup/scheduler.sh',
    'scripts/migrate-catalog.ts',
    'docker/compose.yaml',
    'docker/nginx.conf.template',
    'docker/maintenance.html',
    'docker/monitoring/config.alloy',
    'docker/monitoring/traces.alloy',
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'next.config.ts',
    'postcss.config.mjs',
    'tsconfig.json',
    '.dockerignore',
] as const;

export function prepareBuildSources(root: string): void {
    for (const source of requiredBuildSources) {
        const sourcePath = path.join(root, source);
        const expectedType = source === 'src' || source === 'public' || source === 'docker' ? 'directory' : 'file';
        let valid = false;
        try {
            const stats = statSync(sourcePath);
            valid = expectedType === 'directory' ? stats.isDirectory() : stats.isFile();
        } catch {
            // Report the missing or inaccessible source with its deployment path below.
        }
        if (!valid) {
            throw new Error(
                `Required deployment ${expectedType} "${source}" is missing or has the wrong type. Restore it before deploying.`
            );
        }
    }

    // Git checkouts omit empty directories, but Dockerfile still copies this directory.
    try {
        mkdirSync(path.join(root, 'scripts/postcss'), { recursive: true });
    } catch {
        throw new Error(
            'Cannot prepare deployment directory "scripts/postcss". Ensure scripts/ is writable and scripts/postcss is a directory.'
        );
    }
}

function getDeployExcludes(): string[] {
    return readFileSync(path.resolve('.dockerignore'), 'utf8')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && line !== '*' && !line.startsWith('#') && !line.startsWith('!'))
        .map((line) => {
            // These basename patterns have the same meaning in Docker and rsync.
            if (!line.startsWith('**/') || line.slice(3).includes('/')) {
                throw new Error(`Unsupported deployment exclusion in .dockerignore: ${line}`);
            }
            return `--exclude=${line.slice(3)}`;
        });
}

function isRunning(connection: Connection, name: string): boolean {
    return (
        connection.remote(
            `if test "$(docker inspect --format '{{.State.Running}}' ${shellQuote(name)} 2>/dev/null || true)" = true; then printf true; fi\n`
        ) === 'true'
    );
}

function startCollector(connection: Connection, service: 'traces' | 'monitoring', config: string) {
    const applied = `.deploy/${service}.alloy.applied`;
    connection.remote(`mkdir -p .deploy
if test -f ${shellQuote(applied)} && cmp -s ${shellQuote(config)} ${shellQuote(applied)}; then
    docker compose --env-file .env -f docker/compose.yaml up -d --no-deps ${service}
else
    docker compose --env-file .env -f docker/compose.yaml up -d --no-deps --force-recreate ${service}
fi
`);
}

function recordCollectorConfig(connection: Connection, service: 'traces' | 'monitoring', config: string) {
    connection.remote(`cp ${shellQuote(config)} ${shellQuote(`.deploy/${service}.alloy.applied`)}
`);
}

function waitHealthy(connection: Connection, name: string) {
    console.log(`⏳ Waiting for ${name} to become healthy...`);
    connection.remote(`attempt=0
while test "$attempt" -lt 60; do
    if test "$(docker inspect --format '{{.State.Health.Status}}' ${shellQuote(name)} 2>/dev/null || true)" = healthy; then exit 0; fi
    attempt=$((attempt + 1))
    sleep 2
done
echo ${shellQuote(`${name} did not become healthy.`)} >&2
exit 1
`);
    console.log(`✅ ${name} is healthy.`);
}

function waitCatalogReady(connection: Connection, slot: Slot) {
    const container = `rusys-app-${slot}`;
    const probe = `async function check() {
    const response = await fetch('http://127.0.0.1:3000/api/health/ready', {
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
    });
    process.exit(response.ok && (await response.json()).status === 'ready' ? 0 : 1);
}
check().catch(() => process.exit(1));`;

    connection.remote(`attempt=0
while test "$attempt" -lt 12; do
    if docker exec ${shellQuote(container)} node -e ${shellQuote(probe)} >/dev/null 2>&1; then exit 0; fi
    attempt=$((attempt + 1))
    sleep 2
done
echo ${shellQuote(`${container} could not read the groups collection through the application.`)} >&2
exit 1
`);
}

function waitGateway(connection: Connection) {
    connection.remote(`attempt=0
while test "$attempt" -lt 15; do
    if docker exec rusys-gateway wget -q -O /dev/null http://127.0.0.1/ >/dev/null 2>&1; then exit 0; fi
    attempt=$((attempt + 1))
    sleep 2
done
echo 'The gateway did not serve a successful response.' >&2
exit 1
`);
}

function requireMongoAuthorization(connection: Connection) {
    // A username/password URI alone does not enforce access control on MongoDB.
    connection.remote(`if ! docker exec rusys-db mongosh --quiet --eval 'try { db.getSiblingDB("admin").runCommand({serverStatus: 1}); quit(1); } catch (error) { quit(error.code === 13 ? 0 : 1); }' >/dev/null 2>&1; then
    echo 'MongoDB must reject unauthenticated serverStatus before monitoring can be deployed. Complete the approved authorization rollout first.' >&2
    exit 1
fi
`);
}

function requireMongoMonitoringSecret(connection: Connection) {
    // Resolve only the required NAS secret using Compose's own dotenv parser.
    // The quiet check neither starts a container nor prints the resolved URI.
    connection.remote(`docker compose --env-file .env -f - config --quiet <<'MONGODB_MONITORING_PREFLIGHT'
services:
  monitoring-preflight:
    image: grafana/alloy:v1.20.1
    environment:
      DB_MONITORING_URI: \${DB_MONITORING_URI:?Set DB_MONITORING_URI in the NAS .env after the authorization rollout}
MONGODB_MONITORING_PREFLIGHT
`);
}

function gatewayTarget(connection: Connection): GatewayTarget {
    const target = connection
        .remote(
            `if test -f .deploy/nginx/default.conf && grep -q 'rusys-app-blue:3000' .deploy/nginx/default.conf; then
    printf blue
elif test -f .deploy/nginx/default.conf && grep -q 'rusys-app-green:3000' .deploy/nginx/default.conf; then
    printf green
elif test -f .deploy/nginx/default.conf; then
    sed -n 's/^# rusys-catalog-maintenance: //p' .deploy/nginx/default.conf
fi
`
        )
        .trim();
    if (target === 'blue' || target === 'green') {
        return { slot: target };
    }
    const [maintenance, slot, extra] = target.split(':');
    if (!extra && (maintenance === 'updating' || maintenance === 'failed') && (slot === 'blue' || slot === 'green')) {
        return { slot, maintenance };
    }
    throw new Error('Cannot identify the active application slot.');
}

function gatewayWorkerPids(connection: Connection): string[] {
    const output = connection.remote(`docker exec rusys-gateway sh -c 'for process in /proc/[0-9]*; do
    test -r "$process/cmdline" || continue
    command=$(tr "\\000" " " < "$process/cmdline" 2>/dev/null) || continue
    case "$command" in
        "nginx: worker process"*) printf "%s\\n" "\${process##*/}" ;;
    esac
done'
`);
    const pids = output.trim().split(/\s+/).filter(Boolean);
    if (pids.length === 0 || pids.some((pid) => !/^[1-9]\d*$/.test(pid))) {
        throw new Error('Cannot identify the running Nginx workers.');
    }
    return pids;
}

function waitForGatewayWorkers(connection: Connection, pids: string[]) {
    console.log('⏳ Waiting for the previous Nginx workers to finish...');
    connection.remote(`attempt=0
while test "$attempt" -lt 180; do
    remaining=$(docker exec rusys-gateway sh -c 'for pid in ${pids.join(' ')}; do
        if test -d "/proc/$pid"; then printf "%s " "$pid"; fi
    done')
    if test -z "$remaining"; then exit 0; fi
    attempt=$((attempt + 1))
    sleep 2
done
echo 'Previous Nginx workers did not exit; leaving the previous application running.' >&2
exit 1
`);
}

function reloadGateway(connection: Connection, config: string, verify: () => void) {
    connection.remote(`mkdir -p .deploy/nginx
cp .deploy/nginx/default.conf .deploy/nginx/default.conf.previous
printf %s ${shellQuote(config)} > .deploy/nginx/default.conf.next
mv .deploy/nginx/default.conf.next .deploy/nginx/default.conf
`);

    try {
        connection.remote('docker exec rusys-gateway nginx -t\ndocker exec rusys-gateway nginx -s reload\n');
        verify();
    } catch (error) {
        connection.remote('mv .deploy/nginx/default.conf.previous .deploy/nginx/default.conf\n');
        try {
            connection.remote('docker exec rusys-gateway nginx -t\ndocker exec rusys-gateway nginx -s reload\n');
        } catch {
            // Preserve the original switching failure.
        }
        throw error;
    }
    connection.remote('rm -f .deploy/nginx/default.conf.previous\n');
}

function switchTo(connection: Connection, slot: Slot) {
    const config = readFileSync(path.resolve('docker/nginx.conf.template'), 'utf8').replaceAll(
        '@BACKEND@',
        `rusys-app-${slot}`
    );
    reloadGateway(connection, config, () => waitGateway(connection));
}

export function renderMaintenance(slot: Slot, state: MaintenanceState) {
    const template = readFileSync(path.resolve('docker/nginx.conf.template'), 'utf8');
    const routes = template.indexOf('    # Application routes');
    if (routes === -1) {
        throw new Error('The Nginx template is missing its application routes marker.');
    }
    const page = readFileSync(path.resolve('docker/maintenance.html'), 'utf8')
        .replaceAll('@TITLE@', state === 'updating' ? 'Updating' : 'Update failed')
        .replaceAll('@STATE@', state);
    const file = `rusys-catalog-${state}.html`;
    const config = `# rusys-catalog-maintenance: ${state}:${slot}
${template.slice(0, routes)}
    add_header Cache-Control "no-store" always;
    add_header X-RUSYS-Update-State "${state}" always;

    location = /__rusys-maintenance {
        if ($request_method != GET) { return 503; }
        default_type text/plain;
        return 200 "${state}";
    }
    location / {
        error_page 503 /${file};
        return 503;
    }
    location = /${file} {
        internal;
        alias /etc/nginx/conf.d/${file};
        default_type text/html;
    }
}
`;
    return { page, config, file };
}

function showMaintenance(connection: Connection, slot: Slot, state: MaintenanceState) {
    const { page, config, file } = renderMaintenance(slot, state);
    connection.remote(`mkdir -p .deploy/nginx
printf %s ${shellQuote(page)} > .deploy/nginx/${file}.next
chmod 644 .deploy/nginx/${file}.next
mv .deploy/nginx/${file}.next .deploy/nginx/${file}
`);

    reloadGateway(connection, config, () => {
        connection.remote(`attempt=0
while test "$attempt" -lt 15; do
    if test "$(docker exec rusys-gateway wget -q -O - http://127.0.0.1/__rusys-maintenance 2>/dev/null || true)" = ${shellQuote(state)}; then exit 0; fi
    attempt=$((attempt + 1))
    sleep 2
done
echo 'The gateway did not enter the expected maintenance state.' >&2
exit 1
`);
    });
}

function catalogMigration(connection: Connection, slot: Slot, command: 'check' | 'apply'): string {
    return connection
        .remote(`${compose} run --rm -T --no-deps rusys-app-${slot} node /app/migrate-catalog.mjs ${command}\n`)
        .trim();
}

function compatibilityLabel(connection: Connection, slot: Slot): string {
    const label = connection
        .remote(
            `docker inspect --type container --format '{{index .Config.Labels "app.catalogSchemaVersion"}}' rusys-app-${slot}\n`
        )
        .trim();
    return label === '' || label === '<no value>' ? '0' : label;
}

function acquireDeployLock(connection: Connection) {
    connection.remote(`mkdir -p .deploy
if ! mkdir .deploy/deploy.lock 2>/dev/null; then
    echo 'A deployment lock exists. If no deployment is running, remove .deploy/deploy.lock before retrying.' >&2
    exit 1
fi
`);
}

function releaseDeployLock(connection: Connection) {
    connection.remote('rmdir .deploy/deploy.lock\n');
}

export function deploy(config?: DeployConfig) {
    const connection = createConnection(getConfig(config));

    return {
        name: 'deploy',
        enforce: 'post',
        async closeBundle() {
            console.log('🚀 Starting blue-green deployment...');

            let locked = false;
            let maintenanceSlot: Slot | undefined;
            try {
                prepareBuildSources(process.cwd());
                const deployExcludes = getDeployExcludes();
                acquireDeployLock(connection);
                locked = true;
                if (!isRunning(connection, 'rusys-gateway')) {
                    // noinspection ExceptionCaughtLocallyJS
                    throw new Error('The blue-green gateway is not running.');
                }
                const target = gatewayTarget(connection);
                const previous = target.slot;
                if (target.maintenance) {
                    maintenanceSlot = previous;
                }
                const candidate: Slot = previous === 'blue' ? 'green' : 'blue';
                requireMongoAuthorization(connection);
                requireMongoMonitoringSecret(connection);
                connection.remote('mkdir -p src public scripts/postcss scripts/backup docker/monitoring\n');

                console.log('📤 Uploading source files for the Docker build...');
                connection.upload('src/', ['src/'], ['--delete', '--delete-excluded', ...deployExcludes]);
                connection.upload('public/', ['public/'], ['--delete', '--delete-excluded', ...deployExcludes]);
                connection.upload(
                    'scripts/postcss/',
                    ['scripts/postcss/'],
                    ['--delete', '--delete-excluded', ...deployExcludes]
                );
                connection.upload(
                    'scripts/backup/',
                    ['scripts/backup/run.sh', 'scripts/backup/scheduler.sh'],
                    deployExcludes
                );
                connection.upload('scripts/', ['scripts/migrate-catalog.ts']);
                connection.upload(
                    'docker/',
                    ['docker/'],
                    [
                        '--delete',
                        '--delete-excluded',
                        '--include=/Dockerfile',
                        '--include=/compose.yaml',
                        '--include=/nginx.conf.template',
                        '--include=/maintenance.html',
                        '--include=/monitoring/***',
                        '--include=/backup/***',
                        '--exclude=*',
                    ]
                );
                connection.upload('', [
                    'package.json',
                    'pnpm-lock.yaml',
                    'pnpm-workspace.yaml',
                    'next.config.ts',
                    'postcss.config.mjs',
                    'tsconfig.json',
                    '.dockerignore',
                ]);

                connection.remote('docker compose --env-file .env -f docker/compose.yaml config --quiet\n');
                connection.remote(
                    'docker compose --env-file .env -f docker/compose.yaml run --rm --no-deps monitoring validate /etc/alloy/config.alloy\n'
                );
                connection.remote(
                    'docker compose --env-file .env -f docker/compose.yaml run --rm --no-deps traces-validate\n'
                );
                startCollector(connection, 'traces', 'docker/monitoring/traces.alloy');
                if (!isRunning(connection, 'rusys-traces')) {
                    throw new Error('The traces collector is not running. Check its Alloy configuration.');
                }
                recordCollectorConfig(connection, 'traces', 'docker/monitoring/traces.alloy');
                connection.remote('docker compose --env-file .env -f docker/compose.yaml up -d --no-deps rusys-db\n');
                waitHealthy(connection, 'rusys-db');
                requireMongoAuthorization(connection);
                startCollector(connection, 'monitoring', 'docker/monitoring/config.alloy');
                if (!isRunning(connection, 'rusys-monitoring')) {
                    // noinspection ExceptionCaughtLocallyJS
                    throw new Error('The monitoring container is not running. Check its Alloy configuration and logs.');
                }
                recordCollectorConfig(connection, 'monitoring', 'docker/monitoring/config.alloy');
                console.log(`🔨 Building rusys-app-${candidate} on the server...`);
                connection.remote(
                    `${compose} build --build-arg CATALOG_SCHEMA_VERSION=${CATALOG_SCHEMA_VERSION} rusys-app-${candidate}\n`,
                    true
                );
                const migration = catalogMigration(connection, candidate, 'check');
                if (migration !== 'pending' && migration !== 'current') {
                    throw new Error('The candidate did not report a valid catalog schema status.');
                }

                if (migration === 'pending' || target.maintenance) {
                    const previousWorkers = gatewayWorkerPids(connection);
                    const previousConfig = target.maintenance
                        ? undefined
                        : connection.remote('cat .deploy/nginx/default.conf\n');
                    showMaintenance(connection, previous, 'updating');
                    maintenanceSlot = previous;
                    try {
                        waitForGatewayWorkers(connection, previousWorkers);
                    } catch (error) {
                        // Only a fresh window in this attempt proves both slots and the schema
                        // are still in their original state.
                        if (previousConfig !== undefined) {
                            try {
                                reloadGateway(connection, previousConfig, () => waitGateway(connection));
                                maintenanceSlot = undefined;
                            } catch (restoreError) {
                                console.error('Failed to restore the previous application route:', restoreError);
                            }
                        }
                        throw error;
                    }
                    connection.remote(`grep -Fxq '# rusys-catalog-maintenance: updating:${previous}' .deploy/nginx/default.conf
${compose} stop rusys-app-${previous} rusys-app-${candidate}
`);
                    if (migration === 'pending') {
                        catalogMigration(connection, candidate, 'apply');
                    }
                }

                console.log(`🚀 Starting rusys-app-${candidate}...`);
                connection.remote(
                    `docker compose --env-file .env -f docker/compose.yaml up -d --no-deps --no-build --force-recreate rusys-app-${candidate}\n`
                );
                waitHealthy(connection, `rusys-app-${candidate}`);
                waitCatalogReady(connection, candidate);
                const previousWorkers = maintenanceSlot ? [] : gatewayWorkerPids(connection);
                switchTo(connection, candidate);
                if (maintenanceSlot) {
                    maintenanceSlot = undefined;
                } else {
                    waitForGatewayWorkers(connection, previousWorkers);
                    connection.remote(`if ! grep -q ${shellQuote(`rusys-app-${candidate}:3000`)} .deploy/nginx/default.conf; then
    echo 'The active application slot changed before the previous container could be stopped.' >&2
    exit 1
fi
docker compose --env-file .env -f docker/compose.yaml stop rusys-app-${previous}
`);
                }
                console.log(`Active application slot: ${candidate}`);
                console.log('✅ Deployment completed successfully!');
                releaseDeployLock(connection);
                locked = false;
            } catch (error) {
                if (maintenanceSlot) {
                    try {
                        showMaintenance(connection, maintenanceSlot, 'failed');
                    } catch (reportError) {
                        console.error('Failed to show the catalog update error page:', reportError);
                    }
                }
                if (locked) {
                    try {
                        releaseDeployLock(connection);
                    } catch (cleanupError) {
                        console.error('Failed to remove deployment lock:', cleanupError);
                    }
                }
                console.error('❌ Deployment failed!', error);
                process.exit(1);
            }
        },
    };
}

export function rollback(config?: DeployConfig) {
    const connection = createConnection(getConfig(config));

    return {
        name: 'deploy-rollback',
        enforce: 'post',
        async closeBundle() {
            console.log('↩️  Switching back to the previous application...');

            let locked = false;
            try {
                acquireDeployLock(connection);
                locked = true;
                if (!isRunning(connection, 'rusys-gateway')) {
                    // noinspection ExceptionCaughtLocallyJS
                    throw new Error('The blue-green gateway is not running.');
                }
                const target = gatewayTarget(connection);
                if (target.maintenance) {
                    throw new Error('A catalog maintenance window is active. Retry deployment to resume it.');
                }
                const previous: Slot = target.slot === 'blue' ? 'green' : 'blue';
                const currentSchema = compatibilityLabel(connection, target.slot);
                const rollbackSchema = compatibilityLabel(connection, previous);
                if (!/^\d+$/.test(currentSchema) || currentSchema !== rollbackSchema) {
                    throw new Error('The previous application uses an incompatible catalog schema.');
                }
                const container = `rusys-app-${previous}`;
                if (!isRunning(connection, container)) {
                    // Start the existing container rather than recreating it from the candidate image tag.
                    connection.remote(`docker start ${container}\n`);
                }
                waitHealthy(connection, container);
                if (
                    currentSchema !== '0' &&
                    connection.remote(`docker exec ${container} node /app/migrate-catalog.mjs check\n`).trim() !==
                        'current'
                ) {
                    throw new Error('The previous application cannot use the current catalog schema.');
                }
                waitCatalogReady(connection, previous);
                switchTo(connection, previous);
                console.log(`Rolled back to application slot: ${previous}`);
                console.log('✅ Rollback completed successfully!');
            } catch (error) {
                console.error('❌ Rollback failed!', error);
                process.exitCode = 1;
            } finally {
                if (locked) {
                    releaseDeployLock(connection);
                }
            }
        },
    };
}
