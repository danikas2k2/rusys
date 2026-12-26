import { ObjectId } from 'mongodb';
import { cookies } from 'next/headers';

import { isDevMode } from '~/common/utils/dev';
import { createSession, deleteSession, getSessionProfile, requireSession } from '~/server/auth/session';
import { withinCatalogMutation } from '~/server/data/catalogChanges';
import { db, withinTransaction } from '~/server/db';

vi.mock(import('next/headers'), () => ({ cookies: vi.fn() }));
vi.mock(import('~/common/utils/dev'), () => ({ isDevMode: vi.fn() }));
vi.mock(import('~/server/db'), () => ({ db: vi.fn(), withinTransaction: vi.fn() }));

describe('server session', () => {
    const get = vi.fn();
    const set = vi.fn();
    const remove = vi.fn();
    const insertOne = vi.fn();
    const findOne = vi.fn();
    const deleteOne = vi.fn();

    beforeEach(() => {
        vi.mocked(isDevMode).mockReturnValue(false);
        vi.mocked(cookies).mockResolvedValue({ get, set, delete: remove } as any);
        vi.mocked(db).mockResolvedValue({ collection: () => ({ insertOne, findOne, deleteOne }) } as any);
        vi.stubEnv('GOOGLE_ALLOWED_USERS', 'user@example.com');
    });

    afterEach(() => {
        vi.clearAllMocks();
        vi.unstubAllEnvs();
    });

    it('stores only a hash and sets an HttpOnly cookie', async () => {
        await createSession({ sub: 'google-user', email: 'user@example.com', allowed: true });

        const [cookieName, token, options] = set.mock.calls[0];

        expect(cookieName).toBe('rusys_session');
        expect(token).toMatch(/^[a-f0-9]{64}$/);
        expect(options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/' });
        expect(insertOne).toHaveBeenCalledWith(
            expect.objectContaining({
                tokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            })
        );
        expect(insertOne.mock.calls[0][0].tokenHash).not.toBe(token);
    });

    it('records the originating session only on committed changes and keeps it off the profile', async () => {
        const _id = new ObjectId();
        get.mockReturnValue({ value: 'a'.repeat(64) });
        findOne.mockResolvedValue({ _id, profile: { email: 'user@example.com', name: 'Daiva' } });
        vi.mocked(withinTransaction).mockImplementation((run) => run({} as never));
        const profile = await requireSession();
        expect(profile).toStrictEqual({ email: 'user@example.com', name: 'Daiva' });
        await withinCatalogMutation(profile, { kind: 'catalog-updated' }, async () => false);
        expect(insertOne).not.toHaveBeenCalled();
        await withinCatalogMutation(
            profile,
            () => ({ kind: 'catalog-updated' }),
            async () => true
        );
        await withinCatalogMutation(profile, { kind: 'catalog-imported' }, async () => true);
        expect(insertOne).toHaveBeenCalledTimes(2);
        expect(insertOne.mock.calls[0][0]).toMatchObject({
            originSessionId: _id.toHexString(),
            actor: { name: 'Daiva' },
            detail: { kind: 'catalog-updated' },
        });
    });

    it('rejects requests without a session cookie', async () => {
        get.mockReturnValue(undefined);

        await expect(requireSession()).rejects.toThrow('Unauthorized');
        expect(findOne).not.toHaveBeenCalled();
    });

    it('checks the allowlist again for an existing session', async () => {
        get.mockReturnValue({ value: 'a'.repeat(64) });
        findOne.mockResolvedValue({ profile: { sub: 'google-user', email: 'removed@example.com' } });

        await expect(getSessionProfile()).resolves.toBeUndefined();
    });

    it('revokes a session by deleting its hash and cookie', async () => {
        get.mockReturnValue({ value: 'a'.repeat(64) });

        await deleteSession();

        expect(deleteOne).toHaveBeenCalledWith({ tokenHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
        expect(remove).toHaveBeenCalledWith('rusys_session');
    });
});
