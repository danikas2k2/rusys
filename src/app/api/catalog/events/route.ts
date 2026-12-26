import { getSessionReader } from '~/server/auth/session';
import { sessionIds } from '~/server/auth/sessionIds';
import { CATALOG_CHANGES_COLLECTION, type StoredCatalogChange } from '~/server/data/catalogChanges';
import { db } from '~/server/db';
import { logEvent } from '~/server/logging';

export const runtime = 'nodejs';

const tokenPattern = /^[A-Fa-f0-9]{16,512}$/;
const encoder = new TextEncoder();
const maxAwaitTimeMS = 3_000;
const sessionCheckInterval = 30_000;
const maxStreamLifetime = 120_000;
const maxConnections = 32;
let connections = 0;

function eventId(token: unknown): string | undefined {
    if (typeof token === 'object' && token && '_data' in token) {
        const data = token._data;
        if (typeof data === 'string' && tokenPattern.test(data)) {
            return data;
        }
    }
}

export async function GET(request: Request): Promise<Response> {
    const readSession = await getSessionReader();
    const profile = await readSession();
    if (!profile) {
        // A 204 tells EventSource to stop reconnecting when a session has expired.
        return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    }

    const sessionId = sessionIds.get(profile);
    const collection = (await db()).collection<StoredCatalogChange>(CATALOG_CHANGES_COLLECTION);
    if (connections >= maxConnections) {
        return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '15' } });
    }

    const lastId = request.headers.get('Last-Event-ID');
    const openCursor = (token?: string) =>
        collection.watch([{ $match: { operationType: 'insert' } }], {
            maxAwaitTimeMS,
            ...(token ? { resumeAfter: { _data: token } } : {}),
        });
    let resumeId = lastId && tokenPattern.test(lastId) ? lastId : undefined;
    let cursor = openCursor(resumeId);
    connections++;
    let checkedAt = Date.now();
    let ready = false;
    let stopped = false;
    let streamController: ReadableStreamDefaultController<Uint8Array>;
    let lifetime: ReturnType<typeof setTimeout> | undefined;

    async function close() {
        if (stopped) {
            return;
        }
        stopped = true;
        clearTimeout(lifetime);
        request.signal.removeEventListener('abort', abort);
        await cursor.close().catch(() => undefined);
        connections--;
    }

    function abort() {
        if (!stopped) {
            void close();
            streamController.close();
        }
    }

    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            streamController = controller;
            if (request.signal.aborted) {
                controller.close();
                void close();
                return;
            }
            request.signal.addEventListener('abort', abort, { once: true });
            // Allow old gateway workers to drain after a deployment reload.
            lifetime = setTimeout(abort, maxStreamLifetime);
            controller.enqueue(encoder.encode('retry: 3000\n\n'));
        },
        async pull(controller) {
            if (stopped) {
                return;
            }
            try {
                if (Date.now() - checkedAt >= sessionCheckInterval) {
                    const session = await readSession();
                    if (stopped) {
                        return;
                    }
                    if (!session) {
                        await close();
                        controller.close();
                        return;
                    }
                    checkedAt = Date.now();
                }

                let change;
                try {
                    change = await cursor.tryNext();
                } catch (error) {
                    if (ready || !resumeId || stopped) {
                        throw error;
                    }
                    // The oplog may no longer contain the last received event. Establish a
                    // fresh cursor and let the client refresh the complete catalog.
                    await cursor.close();
                    if (stopped) {
                        return;
                    }
                    resumeId = undefined;
                    cursor = openCursor();
                    change = await cursor.tryNext();
                }
                if (stopped) {
                    return;
                }

                let frame = '';
                if (!ready) {
                    ready = true;
                    const checkpoint = change ? resumeId : (eventId(cursor.resumeToken) ?? resumeId);
                    frame = `id: ${checkpoint ?? ''}\nevent: ready\ndata: {"refresh":${!resumeId}}\n\n`;
                }
                if (change?.operationType === 'insert') {
                    const { actor, detail, originSessionId } = change.fullDocument;
                    const token = eventId(change._id);
                    const id = token ? `id: ${token}\n` : '';
                    frame +=
                        sessionId && sessionId === originSessionId
                            ? `${id}event: catalog-refresh\ndata: {}\n\n`
                            : `${id}event: catalog-change\ndata: ${JSON.stringify({ actor, detail })}\n\n`;
                }
                controller.enqueue(encoder.encode(frame || ': heartbeat\n\n'));
            } catch {
                if (!stopped) {
                    logEvent('request_failed', { method: 'GET', routeType: 'route' }, 'warn');
                    await close();
                    controller.close();
                }
            }
        },
        cancel: close,
    });

    return new Response(stream, {
        headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store, no-transform',
            'X-Accel-Buffering': 'no',
        },
    });
}
