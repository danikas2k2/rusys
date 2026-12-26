import { GET } from '~/app/api/catalog/events/route';
import { getSessionReader } from '~/server/auth/session';
import { sessionIds } from '~/server/auth/sessionIds';
import { db } from '~/server/db';

vi.mock(import('~/server/auth/session'), () => ({ getSessionReader: vi.fn() }));
vi.mock(import('~/server/db'), () => ({ db: vi.fn() }));

const token = '8263515979000000022B0429296E1404';
const decoder = new TextDecoder();

function cursor() {
    return {
        close: vi.fn().mockResolvedValue(undefined),
        tryNext: vi.fn(() => new Promise(() => undefined)),
        resumeToken: { _data: token },
    };
}

describe('gET /api/catalog/events', () => {
    const readSession = vi.fn();
    const watch = vi.fn();

    beforeEach(() => {
        vi.mocked(getSessionReader).mockResolvedValue(readSession);
        readSession.mockResolvedValue({ sub: 'allowed-user' });
        vi.mocked(db).mockResolvedValue({ collection: () => ({ watch }) } as never);
    });

    afterEach(() => {
        vi.clearAllMocks();
        vi.useRealTimers();
    });

    it('stops an unauthenticated EventSource without opening a cursor', async () => {
        readSession.mockResolvedValueOnce(undefined);

        const response = await GET(new Request('http://localhost/api/catalog/events'));

        expect(response.status).toBe(204);
        expect(watch).not.toHaveBeenCalled();
        expect(response.headers.get('Cache-Control')).toBe('no-store');
    });

    it.each([
        ['phone', 'catalog-refresh', '{}'],
        ['desktop', 'catalog-change', '{"actor":{"name":"Daiva"},"detail":{"kind":"catalog-updated"}}'],
    ])('delivers a phone edit to the same user on %s', async (device, event, data) => {
        const profile = { sub: 'allowed-user', name: 'Daiva' };
        sessionIds.set(profile, device);
        readSession.mockResolvedValueOnce(profile);
        const streamCursor = cursor();
        streamCursor.tryNext.mockResolvedValueOnce({
            operationType: 'insert',
            _id: { _data: token },
            fullDocument: {
                originSessionId: 'phone',
                actor: { name: 'Daiva' },
                detail: { kind: 'catalog-updated' },
            },
        });
        watch.mockReturnValueOnce(streamCursor);
        const response = await GET(new Request('http://localhost/api/catalog/events'));
        const reader = response.body!.getReader();
        await reader.read();
        const frame = decoder.decode((await reader.read()).value);
        await reader.cancel();
        expect(frame.split('event: catalog-')).toHaveLength(2);
        expect(frame).toContain(`id: ${token}\nevent: ${event}\ndata: ${data}\n\n`);
    });

    it('streams a committed change with its public actor and a resumable ID', async () => {
        const streamCursor = cursor();
        streamCursor.tryNext.mockResolvedValueOnce({
            operationType: 'insert',
            _id: { _data: token },
            fullDocument: {
                actor: { name: 'Daiva', picture: 'https://lh3.googleusercontent.com/avatar' },
                detail: { kind: 'variant-added', name: 'Litras\nTestas' },
                expiresAt: new Date(),
            },
        });
        watch.mockReturnValueOnce(streamCursor);
        const response = await GET(new Request('http://localhost/api/catalog/events'));
        const reader = response.body!.getReader();

        expect(response.headers.get('Content-Type')).toContain('text/event-stream');
        expect(response.headers.get('Cache-Control')).toBe('no-store, no-transform');
        expect(response.headers.get('X-Accel-Buffering')).toBe('no');
        expect(decoder.decode((await reader.read()).value)).toBe('retry: 3000\n\n');

        const frame = decoder.decode((await reader.read()).value);

        expect(frame).toContain('event: ready\ndata: {"refresh":true}\n\n');
        expect(frame).toContain(`id: ${token}\nevent: catalog-change\n`);

        const data = frame.split('event: catalog-change\ndata: ')[1];

        expect(JSON.parse(data)).toStrictEqual({
            actor: { name: 'Daiva', picture: 'https://lh3.googleusercontent.com/avatar' },
            detail: { kind: 'variant-added', name: 'Litras\nTestas' },
        });
        expect(data.trim()).not.toContain('\n');

        await reader.cancel();

        expect(streamCursor.close).toHaveBeenCalledExactlyOnceWith();
    });

    it('refreshes the catalog when the replay token has expired', async () => {
        const expired = cursor();
        expired.tryNext.mockRejectedValueOnce(new Error('expired token'));
        const fresh = cursor();
        fresh.tryNext.mockResolvedValueOnce(null);
        watch.mockReturnValueOnce(expired).mockReturnValueOnce(fresh);
        const response = await GET(
            new Request('http://localhost/api/catalog/events', {
                headers: { 'Last-Event-ID': token },
            })
        );
        const reader = response.body!.getReader();
        await reader.read();

        expect(decoder.decode((await reader.read()).value)).toContain('event: ready\ndata: {"refresh":true}');
        expect(watch.mock.calls[0][1]).toMatchObject({ resumeAfter: { _data: token } });
        expect(watch.mock.calls[1][1]).not.toHaveProperty('resumeAfter');
        expect(expired.close).toHaveBeenCalledExactlyOnceWith();

        await reader.cancel();
    });

    it('releases the stream when the request is aborted', async () => {
        const streamCursor = cursor();
        let resolvePending!: (change: unknown) => void;
        streamCursor.tryNext.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolvePending = resolve;
                })
        );
        streamCursor.close.mockRejectedValueOnce(new Error('Cursor failed to close'));
        watch.mockReturnValueOnce(streamCursor);
        const controller = new AbortController();
        const response = await GET(new Request('http://localhost/api/catalog/events', { signal: controller.signal }));
        const reader = response.body!.getReader();
        await reader.read();
        controller.abort();
        resolvePending(null);

        await expect(reader.read()).resolves.toMatchObject({ done: true });
        expect(streamCursor.close).toHaveBeenCalledExactlyOnceWith();
    });

    it('closes an open stream when the session is revoked', async () => {
        vi.useFakeTimers();
        const streamCursor = cursor();
        streamCursor.tryNext.mockImplementationOnce(async () => {
            vi.setSystemTime(Date.now() + 30_000);
            return null;
        });
        readSession.mockResolvedValueOnce({ sub: 'allowed-user' }).mockResolvedValueOnce(undefined);
        watch.mockReturnValueOnce(streamCursor);
        const response = await GET(new Request('http://localhost/api/catalog/events'));
        const reader = response.body!.getReader();
        await reader.read();
        await reader.read();

        await expect(reader.read()).resolves.toMatchObject({ done: true });
        expect(streamCursor.close).toHaveBeenCalledExactlyOnceWith();
    });

    it('closes idle streams before the gateway drain deadline', async () => {
        vi.useFakeTimers();
        const streamCursor = cursor();
        watch.mockReturnValueOnce(streamCursor);
        const response = await GET(new Request('http://localhost/api/catalog/events'));
        const reader = response.body!.getReader();
        await reader.read();

        await vi.advanceTimersByTimeAsync(120_000);

        await expect(reader.read()).resolves.toMatchObject({ done: true });
        expect(streamCursor.close).toHaveBeenCalledExactlyOnceWith();
    });

    it('bounds the number of open cursors and admits connections once a stream closes', async () => {
        watch.mockImplementation(cursor);
        const request = new Request('http://localhost/api/catalog/events', {
            headers: { 'Last-Event-ID': 'invalid-token' },
        });
        const open = await Promise.all(Array.from({ length: 32 }, () => GET(request)));
        try {
            const rejected = await GET(request);

            expect(rejected.status).toBe(503);
            expect(rejected.headers.get('Retry-After')).toBe('15');
            expect(watch.mock.calls[0][1]).not.toHaveProperty('resumeAfter');

            await open.pop()!.body!.cancel();
            const reopened = await GET(request);
            open.push(reopened);

            expect(reopened.status).toBe(200);
        } finally {
            await Promise.all(open.map((response) => response.body!.cancel()));
            watch.mockReset();
        }
    });

    it('ends the stream cleanly after MongoDB loses its cursor', async () => {
        const streamCursor = cursor();
        streamCursor.tryNext.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Connection lost'));
        watch.mockReturnValueOnce(streamCursor);
        const response = await GET(new Request('http://localhost/api/catalog/events'));
        const reader = response.body!.getReader();
        await reader.read();
        await reader.read();

        await expect(reader.read()).resolves.toMatchObject({ done: true });
        expect(streamCursor.close).toHaveBeenCalledExactlyOnceWith();
    });

    it('releases resources when the request was aborted before the stream opened', async () => {
        const streamCursor = cursor();
        watch.mockReturnValueOnce(streamCursor);
        const controller = new AbortController();
        controller.abort();
        const response = await GET(new Request('http://localhost/api/catalog/events', { signal: controller.signal }));
        const reader = response.body!.getReader();

        await expect(reader.read()).resolves.toMatchObject({ done: true });
        expect(streamCursor.close).toHaveBeenCalledExactlyOnceWith();
        expect(streamCursor.tryNext).not.toHaveBeenCalled();
    });

    it('keeps an authorized idle stream alive and retains the last valid checkpoint', async () => {
        vi.useFakeTimers();
        const streamCursor = cursor();
        streamCursor.resumeToken = { _data: 'invalid' };
        streamCursor.tryNext
            .mockImplementationOnce(async () => {
                vi.setSystemTime(Date.now() + 30_000);
                return null;
            })
            .mockResolvedValueOnce(null);
        watch.mockReturnValueOnce(streamCursor);
        const response = await GET(
            new Request('http://localhost/api/catalog/events', {
                headers: { 'Last-Event-ID': token },
            })
        );
        const reader = response.body!.getReader();
        await reader.read();
        const ready = decoder.decode((await reader.read()).value);
        const heartbeat = decoder.decode((await reader.read()).value);
        await reader.cancel();

        expect(ready).toContain(`id: ${token}\nevent: ready\ndata: {"refresh":false}`);
        expect(heartbeat).toBe(': heartbeat\n\n');
        expect(readSession).toHaveBeenCalledTimes(2);
    });

    it('emits a change even when the database returns no usable event ID', async () => {
        const streamCursor = cursor();
        streamCursor.tryNext.mockResolvedValueOnce({
            operationType: 'insert',
            _id: null,
            fullDocument: { actor: {}, detail: { kind: 'catalog-updated' } },
        });
        watch.mockReturnValueOnce(streamCursor);
        const response = await GET(new Request('http://localhost/api/catalog/events'));
        const reader = response.body!.getReader();
        await reader.read();
        const frame = decoder.decode((await reader.read()).value);
        await reader.cancel();

        expect(frame).toContain('\n\nevent: catalog-change\n');
        expect(frame.match(/^id:/gm)).toHaveLength(1);
    });
});
