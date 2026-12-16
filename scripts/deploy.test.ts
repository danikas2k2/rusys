import { execFileSync } from 'node:child_process';
import type * as childProcess from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { deploy, prepareBuildSources, rollback } from './deploy';

vi.mock(import('node:child_process'), () => ({ execFileSync: vi.fn() }));

const requiredFiles = [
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
];

const roots: string[] = [];

function buildSourceFixture(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'rusys-deploy-test-'));
    roots.push(root);
    for (const directory of ['src', 'public', 'docker/monitoring', 'docker/backup', 'scripts/backup']) {
        mkdirSync(path.join(root, directory), { recursive: true });
    }
    for (const file of requiredFiles) {
        writeFileSync(path.join(root, file), 'fixture');
    }
    return root;
}

describe('prepareBuildSources', () => {
    afterEach(() => {
        for (const root of roots.splice(0)) {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('creates an empty PostCSS directory when the checkout omits it', () => {
        const root = buildSourceFixture();

        prepareBuildSources(root);

        expect(statSync(path.join(root, 'scripts/postcss')).isDirectory()).toBe(true);
    });

    it('preserves existing PostCSS build inputs', () => {
        const root = buildSourceFixture();
        mkdirSync(path.join(root, 'scripts/postcss'), { recursive: true });
        writeFileSync(path.join(root, 'scripts/postcss/custom.js'), 'postcss plugin');

        prepareBuildSources(root);

        expect(statSync(path.join(root, 'scripts/postcss/custom.js')).isFile()).toBe(true);
    });

    it('identifies a missing required PostCSS config before deployment', () => {
        const root = buildSourceFixture();
        rmSync(path.join(root, 'postcss.config.mjs'));

        expect(() => prepareBuildSources(root)).toThrow(
            'Required deployment file "postcss.config.mjs" is missing or has the wrong type. Restore it before deploying.'
        );
    });

    it('identifies a missing required source directory before deployment', () => {
        const root = buildSourceFixture();
        rmSync(path.join(root, 'src'), { recursive: true });

        expect(() => prepareBuildSources(root)).toThrow(
            'Required deployment directory "src" is missing or has the wrong type. Restore it before deploying.'
        );
    });

    it('identifies a missing monitoring config before deployment', () => {
        const root = buildSourceFixture();
        rmSync(path.join(root, 'docker/monitoring/config.alloy'));

        expect(() => prepareBuildSources(root)).toThrow(
            'Required deployment file "docker/monitoring/config.alloy" is missing or has the wrong type. Restore it before deploying.'
        );
    });

    it('rejects a file where the optional PostCSS directory must be', () => {
        const root = buildSourceFixture();
        writeFileSync(path.join(root, 'scripts/postcss'), 'fixture');

        expect(() => prepareBuildSources(root)).toThrow(
            'Cannot prepare deployment directory "scripts/postcss". Ensure scripts/ is writable and scripts/postcss is a directory.'
        );
    });
});

describe('deploy previous slot cleanup', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.mocked(execFileSync).mockReset();
    });

    function mockRemote(
        workerPids = '17\n19\n',
        failWait = false,
        activeAfterSwitch: 'blue' | 'green' = 'green',
        monitoringRunning = true,
        failAlloyValidation = false,
        failNginxValidation = false,
        failMongoAuthorizationCheck = 0,
        missingMongoSecret = false,
        failCatalogReadiness = false,
        migration: {
            state?: string;
            failCheck?: boolean;
            failApply?: boolean;
            failRestore?: boolean;
            gateway?: string;
            blueVersion?: string;
            greenVersion?: string;
            blueRunning?: boolean;
        } = {}
    ) {
        const scripts: string[] = [];
        vi.mocked(execFileSync).mockImplementation((file, _args, options) => {
            if (file !== 'ssh') {
                return '';
            }
            const script = String(options?.input);
            scripts.push(script);
            if (script.includes('/app/migrate-catalog.mjs check')) {
                if (migration.failCheck) {
                    throw new Error('Unsupported catalog version');
                }
                return `${migration.state ?? 'current'}\n`;
            }
            if (script.includes('/app/migrate-catalog.mjs apply') && migration.failApply) {
                throw new Error('Migration failed');
            }
            if (script.includes('cat .deploy/nginx/default.conf')) {
                return 'server { location / { proxy_pass http://rusys-app-blue:3000; } }\n';
            }
            if (script.includes('The gateway did not serve a successful response.') && migration.failRestore) {
                throw new Error('Gateway restore timed out');
            }
            if (script.includes('app.catalogSchemaVersion')) {
                return script.includes('rusys-app-blue')
                    ? (migration.blueVersion ?? '')
                    : (migration.greenVersion ?? '');
            }
            if (script.includes('MONGODB_MONITORING_PREFLIGHT') && missingMongoSecret) {
                throw new Error('Set DB_MONITORING_URI in the NAS .env after the authorization rollout');
            }
            if (script.includes('error.code === 13')) {
                const checks = scripts.filter((value) => value.includes('error.code === 13')).length;
                if (checks === failMongoAuthorizationCheck) {
                    throw new Error('MongoDB authorization is not enforced');
                }
            }
            if (script.includes('nginx -t') && failNginxValidation) {
                throw new Error('Invalid Nginx configuration');
            }
            if (script.includes('monitoring validate /etc/alloy/config.alloy') && failAlloyValidation) {
                throw new Error('Invalid Alloy configuration');
            }
            if (script.includes('.State.Running')) {
                if (script.includes('rusys-monitoring') && !monitoringRunning) {
                    return '';
                }
                if (script.includes('rusys-app-blue') && migration.blueRunning === false) {
                    return '';
                }
                return 'true';
            }
            if (script.includes('.State.Health.Status')) {
                return 'healthy';
            }
            if (script.includes('/api/health/ready') && failCatalogReadiness) {
                throw new Error('Candidate could not read groups');
            }
            if (script.includes('printf blue') && script.includes('printf green')) {
                return migration.gateway ?? 'blue';
            }
            if (script.includes('for process in /proc/[0-9]*')) {
                return workerPids;
            }
            if (script.includes('remaining=$(') && failWait) {
                throw new Error('Worker drain timed out');
            }
            if (script.includes('stop rusys-app-blue') && activeAfterSwitch === 'blue') {
                throw new Error('The active application slot changed before the previous container could be stopped.');
            }
            return '';
        });
        return scripts;
    }

    function deployment() {
        return deploy({ serverUser: 'deploy', serverHost: 'example.test', remotePath: '/srv/rusys' }).closeBundle();
    }

    function mockFailedDeploy() {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(process, 'exit').mockImplementation(() => {
            throw new Error('Deployment exited');
        });
    }

    function mockMigration(migration: NonNullable<Parameters<typeof mockRemote>[9]>, failDrain = false) {
        return mockRemote('17\n19\n', failDrain, 'green', true, false, false, 0, false, false, migration);
    }

    it('drains and stops both application slots before changing the catalog', async () => {
        const scripts = mockMigration({ state: 'pending' });

        await deployment();

        const check = scripts.findIndex((script) => script.includes('/app/migrate-catalog.mjs check'));
        const maintenance = scripts.findIndex((script) =>
            script.includes('# rusys-catalog-maintenance: updating:blue')
        );
        const drain = scripts.findIndex((script) => script.includes('remaining=$('));
        const stop = scripts.findIndex((script) => script.includes('stop rusys-app-blue rusys-app-green'));
        const migrate = scripts.findIndex((script) => script.includes('/app/migrate-catalog.mjs apply'));
        const start = scripts.findIndex((script) => script.includes('--force-recreate rusys-app-green'));
        const release = scripts.findIndex(
            (script) => script.includes('default.conf.next') && script.includes('proxy_pass http://$backend')
        );

        expect(check >= 0 && check < maintenance).toBe(true);
        expect(scripts[maintenance]).toContain('return 503;');
        expect(scripts[maintenance]).not.toContain('proxy_pass');
        expect(scripts.some((script) => script.includes('<h1>Updating</h1>'))).toBe(true);
        expect(drain).toBeGreaterThan(maintenance);
        expect(stop).toBeGreaterThan(drain);
        expect(migrate).toBeGreaterThan(stop);
        expect(start).toBeGreaterThan(migrate);
        expect(release).toBeGreaterThan(start);
    });

    it('shows the failed update page without restarting either slot after a migration error', async () => {
        const scripts = mockMigration({ state: 'pending', failApply: true });
        mockFailedDeploy();

        await expect(deployment()).rejects.toThrow('Deployment exited');

        expect(scripts.some((script) => script.includes('<h1>Update failed</h1>'))).toBe(true);
        expect(scripts.some((script) => script.includes('# rusys-catalog-maintenance: failed:blue'))).toBe(true);
        expect(scripts.some((script) => script.includes('--force-recreate rusys-app-green'))).toBe(false);
        expect(scripts.some((script) => script.includes('proxy_pass http://$backend'))).toBe(false);
    });

    it('restores the original route when a fresh maintenance window cannot drain', async () => {
        const scripts = mockMigration({ state: 'pending' }, true);
        mockFailedDeploy();

        await expect(deployment()).rejects.toThrow('Deployment exited');

        const drain = scripts.findIndex((script) => script.includes('remaining=$('));
        const restore = scripts.findIndex((script) => script.includes('proxy_pass http://rusys-app-blue:3000'));

        expect(restore).toBeGreaterThan(drain);
        expect(scripts.some((script) => script.includes('# rusys-catalog-maintenance: failed:blue'))).toBe(false);
        expect(scripts.some((script) => script.includes('/app/migrate-catalog.mjs apply'))).toBe(false);
        expect(scripts.some((script) => script.includes('stop rusys-app-'))).toBe(false);
    });

    it.each([
        { gateway: 'failed:blue', shouldRestore: false },
        { failRestore: true, shouldRestore: true },
    ])(
        'keeps maintenance active when draining fails and routing cannot resume with %j',
        async ({ shouldRestore, ...migration }) => {
            const scripts = mockMigration({ state: 'pending', ...migration }, true);
            mockFailedDeploy();

            await expect(deployment()).rejects.toThrow('Deployment exited');

            expect(scripts.some((script) => script.includes('# rusys-catalog-maintenance: failed:blue'))).toBe(true);
            expect(scripts.some((script) => script.includes('proxy_pass http://rusys-app-blue:3000'))).toBe(
                shouldRestore
            );
            expect(scripts.some((script) => script.includes('/app/migrate-catalog.mjs apply'))).toBe(false);
        }
    );

    it('resumes maintenance after the schema was already migrated', async () => {
        const scripts = mockMigration({ gateway: 'failed:blue', state: 'current' });

        await deployment();

        expect(scripts.some((script) => script.includes('# rusys-catalog-maintenance: updating:blue'))).toBe(true);
        expect(scripts.some((script) => script.includes('/app/migrate-catalog.mjs apply'))).toBe(false);
        expect(scripts.some((script) => script.includes('set $backend rusys-app-green:3000'))).toBe(true);
    });

    it.each([{ failCheck: true }, { state: 'unknown' }])(
        'preserves existing traffic when schema preflight fails with %j',
        async (migration) => {
            const scripts = mockMigration(migration);
            mockFailedDeploy();

            await expect(deployment()).rejects.toThrow('Deployment exited');

            expect(scripts.some((script) => script.includes('default.conf.next'))).toBe(false);
            expect(scripts.some((script) => script.includes('stop rusys-app-'))).toBe(false);
        }
    );

    it.each([
        {
            gateway: 'green',
            blueVersion: '',
            greenVersion: '1',
            blueRunning: false,
            message: 'The previous application uses an incompatible catalog schema.',
        },
        {
            gateway: 'green',
            blueVersion: '1',
            greenVersion: '1',
            state: 'pending',
            message: 'The previous application cannot use the current catalog schema.',
        },
        {
            gateway: 'failed:blue',
            blueVersion: '1',
            greenVersion: '1',
            message: 'A catalog maintenance window is active. Retry deployment to resume it.',
        },
    ])(
        'refuses rollback when the catalog cannot be served by the old slot with %j',
        async ({ message, ...migration }) => {
            const scripts = mockMigration(migration);
            const previous = process.exitCode;
            const error = vi.spyOn(console, 'error').mockImplementation(() => {});

            try {
                await rollback({
                    serverUser: 'deploy',
                    serverHost: 'example.test',
                    remotePath: '/srv/rusys',
                }).closeBundle();

                expect(process.exitCode).toBe(1);
                expect(error).toHaveBeenCalledWith('❌ Rollback failed!', expect.objectContaining({ message }));
                expect(scripts.some((script) => script.includes('docker start rusys-app-blue'))).toBe(false);
                expect(scripts.some((script) => script.includes('default.conf.next'))).toBe(false);
                expect(scripts.some((script) => script.includes('rmdir .deploy/deploy.lock'))).toBe(true);
            } finally {
                process.exitCode = previous;
            }
        }
    );

    it('checks the previous container schema and readiness before a compatible rollback', async () => {
        const scripts = mockMigration({ gateway: 'green', blueVersion: '1', greenVersion: '1', blueRunning: false });

        await rollback({ serverUser: 'deploy', serverHost: 'example.test', remotePath: '/srv/rusys' }).closeBundle();

        const check = scripts.findIndex((script) =>
            script.includes('docker exec rusys-app-blue node /app/migrate-catalog.mjs check')
        );
        const ready = scripts.findIndex(
            (script) => script.includes('/api/health/ready') && script.includes("docker exec 'rusys-app-blue'")
        );
        const cutover = scripts.findIndex((script) => script.includes('default.conf.next'));
        const start = scripts.findIndex((script) => script.includes('docker start rusys-app-blue'));
        const label = scripts.findIndex(
            (script) => script.includes('app.catalogSchemaVersion') && script.includes('rusys-app-blue')
        );

        expect(start).toBeGreaterThan(label);
        expect(check).toBeGreaterThan(start);
        expect(ready).toBeGreaterThan(check);
        expect(cutover).toBeGreaterThan(ready);
        expect(scripts.some((script) => script.includes('rmdir .deploy/deploy.lock'))).toBe(true);
    });

    it('checks the candidate catalog over loopback before switching traffic', async () => {
        const scripts = mockRemote();

        await deployment();

        const start = scripts.findIndex((script) => script.includes('--force-recreate rusys-app-green'));
        const probe = scripts.findIndex((script) => script.includes('/api/health/ready'));
        const switchConfig = scripts.findIndex((script) => script.includes('default.conf.next'));

        expect(start).toBeGreaterThanOrEqual(0);
        expect(probe).toBeGreaterThan(start);
        expect(switchConfig).toBeGreaterThan(probe);
        expect(scripts[probe]).toContain("docker exec 'rusys-app-green' node -e");
        expect(scripts[probe]).toContain('127.0.0.1:3000/api/health/ready');
    });

    it.each([
        { body: '{"status":"ready"}', status: 200, exitCode: 0 },
        { body: '<html>Guest page</html>', status: 200, exitCode: 1 },
        { body: '{"status":"ok"}', status: 200, exitCode: 1 },
        { body: '{"status":"ready"}', status: 503, exitCode: 1 },
    ])('uses readiness response $status $body as exit code $exitCode', async ({ body, status, exitCode }) => {
        const scripts = mockRemote();

        await deployment();

        const probe = scripts.find((script) => script.includes("docker exec 'rusys-app-green' node -e"))!;
        const command = probe.slice(probe.indexOf('node -e '), probe.indexOf(' >/dev/null'));
        const bootstrap =
            'globalThis.fetch = async () => new Response(process.env.RUSYS_TEST_PROBE_BODY, { status: Number(process.env.RUSYS_TEST_PROBE_STATUS) });';
        const { spawnSync } = await vi.importActual<typeof childProcess>('node:child_process');
        const result = spawnSync('sh', ['-c', command], {
            env: {
                ...process.env,
                NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(bootstrap)}`,
                RUSYS_TEST_PROBE_BODY: body,
                RUSYS_TEST_PROBE_STATUS: String(status),
            },
        });

        expect(result.status).toBe(exitCode);
    });

    it('leaves the active slot serving when the candidate cannot read the catalog', async () => {
        const scripts = mockRemote('17\n19\n', false, 'green', true, false, false, 0, false, true);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(process, 'exit').mockImplementation(() => {
            throw new Error('Deployment exited');
        });

        await expect(deployment()).rejects.toThrow('Deployment exited');

        expect(scripts.some((script) => script.includes('/api/health/ready'))).toBe(true);
        expect(scripts.some((script) => script.includes('default.conf.next'))).toBe(false);
        expect(scripts.some((script) => script.includes('nginx -s reload'))).toBe(false);
        expect(scripts.some((script) => script.includes('stop rusys-app-blue'))).toBe(false);
        expect(scripts.some((script) => script.includes('rmdir .deploy/deploy.lock'))).toBe(true);
    });

    it('waits for pre-reload workers to exit before stopping the old slot', async () => {
        const scripts = mockRemote();

        await deployment();

        const capture = scripts.findIndex((script) => script.includes('for process in /proc/[0-9]*'));
        const reload = scripts.findIndex((script) => script.includes('nginx -s reload'));
        const wait = scripts.findIndex((script) => script.includes('remaining=$('));
        const stop = scripts.findIndex((script) => script.includes('stop rusys-app-blue'));

        expect(capture).toBeGreaterThanOrEqual(0);
        expect(reload).toBeGreaterThan(capture);
        expect(wait).toBeGreaterThan(reload);
        expect(scripts[wait]).toContain('for pid in 17 19');
        expect(scripts[wait]).toContain('while test "$attempt" -lt 180; do');

        expect(stop).toBeGreaterThan(wait);
        expect(scripts[stop]).toContain("if ! grep -q 'rusys-app-green:3000'");
    });

    it('validates and recreates Alloy from the uploaded config before building the app', async () => {
        const scripts = mockRemote();

        await deployment();

        const upload = vi
            .mocked(execFileSync)
            .mock.calls.find(
                ([file, args]) => file === 'rsync' && Array.isArray(args) && args.includes('--include=/monitoring/***')
            );

        expect(upload).toBeDefined();

        const config = scripts.findIndex((script) =>
            script.includes('compose --env-file .env -f docker/compose.yaml config --quiet')
        );
        const validate = scripts.findIndex((script) =>
            script.includes('run --rm --no-deps monitoring validate /etc/alloy/config.alloy')
        );
        const database = scripts.findIndex((script) => script.includes('up -d --no-deps rusys-db'));
        const monitoring = scripts.findIndex((script) =>
            script.includes('up -d --no-deps --force-recreate monitoring')
        );
        const build = scripts.findIndex((script) => script.includes(' build --build-arg '));

        expect(config).toBeGreaterThanOrEqual(0);
        expect(validate).toBeGreaterThan(config);
        expect(database).toBeGreaterThan(validate);
        expect(monitoring).toBeGreaterThan(database);
        expect(build).toBeGreaterThan(monitoring);
    });

    it.each([
        ['traces', 'traces.alloy'],
        ['monitoring', 'config.alloy'],
    ])('recreates %s only when its applied Alloy configuration differs', async (service, file) => {
        const scripts = mockRemote();

        await deployment();

        const start = scripts.find((script) => script.includes(`--force-recreate ${service}`));

        expect(start).toContain(`cmp -s 'docker/monitoring/${file}' '.deploy/${service}.alloy.applied'`);
        expect(start).toContain(`up -d --no-deps ${service}`);

        const running = scripts.findIndex(
            (script) => script.includes(`.State.Running`) && script.includes(`rusys-${service}`)
        );
        const record = scripts.findIndex((script) =>
            script.includes(`cp 'docker/monitoring/${file}' '.deploy/${service}.alloy.applied'`)
        );

        expect(record).toBeGreaterThan(running);
    });

    it.each([
        ['traces', 'traces.alloy'],
        ['monitoring', 'config.alloy'],
    ])('runs the correct Compose command for %s configuration changes', async (service, file) => {
        const scripts = mockRemote();
        await deployment();
        const start = scripts.find((script) => script.includes(`--force-recreate ${service}`));

        expect(start).toBeDefined();

        const root = mkdtempSync(path.join(tmpdir(), 'rusys-collector-test-'));
        try {
            mkdirSync(path.join(root, 'docker/monitoring'), { recursive: true });
            mkdirSync(path.join(root, '.deploy'));
            const docker = path.join(root, 'docker-command');
            mkdirSync(docker);
            const executable = path.join(docker, 'docker');
            writeFileSync(executable, '#!/bin/sh\nprintf "%s\\n" "$*"\n');
            chmodSync(executable, 0o755);
            const config = path.join(root, 'docker/monitoring', file);
            const marker = path.join(root, '.deploy', `${service}.alloy.applied`);
            writeFileSync(config, 'current');
            const real = await vi.importActual<typeof childProcess>('node:child_process');
            const run = () =>
                real.execFileSync('sh', ['-c', start!.slice(start!.indexOf('mkdir -p .deploy'))], {
                    cwd: root,
                    encoding: 'utf8',
                    env: { ...process.env, PATH: `${docker}:${process.env.PATH}` },
                });

            expect(run()).toContain(`--force-recreate ${service}`);

            writeFileSync(marker, 'current');

            expect(run()).toContain(`up -d --no-deps ${service}`);
            expect(run()).not.toContain('--force-recreate');

            writeFileSync(config, 'changed');

            expect(run()).toContain(`--force-recreate ${service}`);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('uploads the backup image inputs without deleting the backup Dockerfile', async () => {
        mockRemote();
        await deployment();

        const uploads = vi.mocked(execFileSync).mock.calls.filter(([file]) => file === 'rsync');

        expect(uploads.some(([, args]) => Array.isArray(args) && args.includes('--include=/backup/***'))).toBe(true);
        expect(
            uploads.some(
                ([, args]) =>
                    Array.isArray(args) &&
                    args.some((arg) => typeof arg === 'string' && arg.endsWith('/scripts/backup/run.sh')) &&
                    args.some((arg) => typeof arg === 'string' && arg.endsWith('/scripts/backup/scheduler.sh'))
            )
        ).toBe(true);
    });

    it('validates Nginx before every reload, including restoration after failed validation', async () => {
        const scripts = mockRemote('17\n19\n', false, 'green', true, false, true);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(process, 'exit').mockImplementation(() => {
            throw new Error('Deployment exited');
        });

        await expect(deployment()).rejects.toThrow('Deployment exited');

        const reloads = scripts.filter((script) => script.includes('nginx -s reload'));

        expect(reloads).toHaveLength(2);

        for (const script of reloads) {
            expect(script.indexOf('nginx -t')).toBeLessThan(script.indexOf('nginx -s reload'));
            expect(script).toContain('set -eu');
        }
        const restore = scripts.findIndex((script) =>
            script.includes('mv .deploy/nginx/default.conf.previous .deploy/nginx/default.conf')
        );

        expect(restore).toBeGreaterThan(scripts.indexOf(reloads[0]));
        expect(restore).toBeLessThan(scripts.lastIndexOf(reloads[1]));
        expect(scripts.some((script) => script.includes('stop rusys-app-blue'))).toBe(false);
    });

    it.each([1, 2])(
        'stops deployment on MongoDB authorization check %i before activating monitoring',
        async (check) => {
            const scripts = mockRemote('17\n', false, 'green', true, false, false, check);
            vi.spyOn(console, 'error').mockImplementation(() => {});
            vi.spyOn(process, 'exit').mockImplementation(() => {
                throw new Error('Deployment exited');
            });

            await expect(deployment()).rejects.toThrow('Deployment exited');

            expect(scripts.some((script) => script.includes('up -d --no-deps --force-recreate monitoring'))).toBe(
                false
            );
            expect(scripts.some((script) => script.includes(' build --build-arg '))).toBe(false);
            expect(scripts.some((script) => script.includes('up -d --no-deps rusys-db'))).toBe(check === 2);
            expect(vi.mocked(execFileSync).mock.calls.some(([file]) => file === 'rsync')).toBe(check === 2);
        }
    );

    it('preserves remote configuration when the NAS monitoring URI is missing or empty', async () => {
        const scripts = mockRemote('17\n', false, 'green', true, false, false, 0, true);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(process, 'exit').mockImplementation(() => {
            throw new Error('Deployment exited');
        });

        await expect(deployment()).rejects.toThrow('Deployment exited');

        expect(vi.mocked(execFileSync).mock.calls.some(([file]) => file === 'rsync')).toBe(false);
        expect(scripts.some((script) => script.includes('up -d'))).toBe(false);
    });

    it('does not build the app when Alloy fails to start', async () => {
        const scripts = mockRemote('17\n19\n', false, 'green', false);
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(process, 'exit').mockImplementation(() => {
            throw new Error('Deployment exited');
        });

        await expect(deployment()).rejects.toThrow('Deployment exited');

        expect(error).toHaveBeenCalledWith(
            '❌ Deployment failed!',
            expect.objectContaining({
                message: 'The monitoring container is not running. Check its Alloy configuration and logs.',
            })
        );
        expect(scripts.some((script) => script.includes("cp 'docker/monitoring/config.alloy'"))).toBe(false);
        expect(scripts.some((script) => script.includes(' build --build-arg '))).toBe(false);
    });

    it('keeps the running services when Alloy validation fails', async () => {
        const scripts = mockRemote('17\n19\n', false, 'green', true, true);
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(process, 'exit').mockImplementation(() => {
            throw new Error('Deployment exited');
        });

        await expect(deployment()).rejects.toThrow('Deployment exited');

        expect(error).toHaveBeenCalledWith(
            '❌ Deployment failed!',
            expect.objectContaining({ message: 'Invalid Alloy configuration' })
        );
        expect(scripts.some((script) => script.includes('up -d --no-deps --force-recreate monitoring'))).toBe(false);
        expect(scripts.some((script) => script.includes(' build --build-arg '))).toBe(false);
    });

    it('leaves the old slot running if the worker drain times out', async () => {
        const scripts = mockRemote('17\n', true);
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(process, 'exit').mockImplementation(() => {
            throw new Error('Deployment exited');
        });

        await expect(deployment()).rejects.toThrow('Deployment exited');

        expect(error).toHaveBeenCalledWith(
            '❌ Deployment failed!',
            expect.objectContaining({ message: 'Worker drain timed out' })
        );
        expect(scripts.some((script) => script.includes('stop rusys-app-blue'))).toBe(false);
    });

    it('does not switch or stop a slot when no nginx workers can be identified', async () => {
        const scripts = mockRemote('');
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(process, 'exit').mockImplementation(() => {
            throw new Error('Deployment exited');
        });

        await expect(deployment()).rejects.toThrow('Deployment exited');

        expect(error).toHaveBeenCalledWith(
            '❌ Deployment failed!',
            expect.objectContaining({ message: 'Cannot identify the running Nginx workers.' })
        );
        expect(scripts.some((script) => script.includes('nginx -s reload'))).toBe(false);
        expect(scripts.some((script) => script.includes('stop rusys-app-blue'))).toBe(false);
    });

    it('rejects a malformed worker PID before putting it in a remote command', async () => {
        const scripts = mockRemote('17;false\n');
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(process, 'exit').mockImplementation(() => {
            throw new Error('Deployment exited');
        });

        await expect(deployment()).rejects.toThrow('Deployment exited');

        expect(error).toHaveBeenCalledWith(
            '❌ Deployment failed!',
            expect.objectContaining({ message: 'Cannot identify the running Nginx workers.' })
        );
        expect(scripts.some((script) => script.includes('nginx -s reload'))).toBe(false);
    });

    it('does not stop a slot if it became active again while waiting', async () => {
        const scripts = mockRemote('17\n', false, 'blue');
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(process, 'exit').mockImplementation(() => {
            throw new Error('Deployment exited');
        });

        await expect(deployment()).rejects.toThrow('Deployment exited');

        expect(error).toHaveBeenCalledWith(
            '❌ Deployment failed!',
            expect.objectContaining({
                message: 'The active application slot changed before the previous container could be stopped.',
            })
        );
        expect(scripts.some((script) => script.includes("if ! grep -q 'rusys-app-green:3000'"))).toBe(true);
    });
});
