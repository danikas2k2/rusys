import { act, render, screen } from '@testing-library/react';
import { MockTheme } from '@tests/MockTheme';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

import { CatalogEvents } from '~/components/app/CatalogEvents';
import { getProductsAction } from '~/server/actions/products';
import { CATALOG_KEYS } from '~/store/catalog';

vi.mock(import('~/server/actions/products'));

const catalog = {
    groups: [{ group: 'Kompotai', order: 0 }],
    products: [],
    summary: [],
    variants: [],
    years: [],
};

function mountCatalog() {
    const client = new QueryClient();
    const view = render(
        <QueryClientProvider client={client}>
            <MockTheme>
                <CatalogEvents />
            </MockTheme>
        </QueryClientProvider>
    );
    return { ...view, client };
}

describe('<CatalogEvents>', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
        vi.clearAllMocks();
    });

    it('leaves the catalog available when EventSource is unsupported', () => {
        vi.stubGlobal('EventSource', undefined);
        mountCatalog();

        expect(getProductsAction).not.toHaveBeenCalled();
    });

    it('refreshes silently for edits from this session', async () => {
        vi.useFakeTimers();
        const events = new EventTarget();
        function makeEventSource() {
            return Object.assign(events, { close: vi.fn() });
        }
        vi.stubGlobal('EventSource', makeEventSource);
        vi.mocked(getProductsAction).mockResolvedValue(catalog);
        const { client } = mountCatalog();
        await act(async () => {
            events.dispatchEvent(new MessageEvent('catalog-refresh', { data: '{}' }));
            await vi.advanceTimersByTimeAsync(100);
        });
        expect(client.getQueryData(CATALOG_KEYS.groups)).toStrictEqual(catalog.groups);
        expect(screen.getByRole('status')).toBeEmptyDOMElement();
    });

    it('refreshes the cache and announces a change attributed to its actor', async () => {
        vi.useFakeTimers();
        const events = new EventTarget();
        const close = vi.fn();
        function makeEventSource() {
            return Object.assign(events, { close });
        }
        const open = vi.fn(makeEventSource);
        vi.stubGlobal('EventSource', open);
        vi.mocked(getProductsAction).mockResolvedValue(catalog);
        const { unmount, client } = mountCatalog();

        expect(open).toHaveBeenCalledWith('/api/catalog/events');

        await act(async () => {
            events.dispatchEvent(new MessageEvent('ready', { data: '{"refresh":true}' }));
            events.dispatchEvent(
                new MessageEvent('catalog-change', {
                    data: JSON.stringify({
                        actor: { name: 'Daiva', picture: 'https://lh3.googleusercontent.com/avatar' },
                        detail: { kind: 'category-renamed', name: 'Trilitrai', target: 'Kompotai' },
                    }),
                })
            );
            await vi.advanceTimersByTimeAsync(100);
        });

        expect(getProductsAction).toHaveBeenCalledExactlyOnceWith();
        expect(client.getQueryData(CATALOG_KEYS.groups)).toStrictEqual([{ group: 'Kompotai', order: 0 }]);

        const status = screen.getByRole('status');

        expect(status).toHaveTextContent('Daiva');
        expect(status).toHaveTextContent('Renamed category “Trilitrai” to “Kompotai”');

        unmount();

        expect(close).toHaveBeenCalledExactlyOnceWith();
    });

    it('reopens a terminal connection after confirming the session and retries a failed refresh', async () => {
        vi.useFakeTimers();
        const events: TestEventSource[] = [];
        class TestEventSource extends EventTarget {
            static CLOSED = 2;
            readyState = 1;
            close = vi.fn();
            constructor() {
                super();
                events.push(this);
            }
        }
        vi.stubGlobal('EventSource', TestEventSource);
        const check = vi
            .fn()
            .mockResolvedValueOnce(new Response(null, { status: 503 }))
            .mockResolvedValueOnce(new Response(null, { status: 200 }));
        vi.stubGlobal('fetch', check);
        vi.mocked(getProductsAction).mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce(catalog);
        const { client } = mountCatalog();

        await act(async () => {
            events[0].readyState = TestEventSource.CLOSED;
            events[0].dispatchEvent(new Event('error'));
            await vi.advanceTimersByTimeAsync(30_000);
        });

        expect(events).toHaveLength(2);
        expect(check).toHaveBeenCalledWith('/api/v1/offline/identity', { cache: 'no-store' });

        await act(async () => {
            events[1].dispatchEvent(new MessageEvent('ready', { data: '{"refresh":true}' }));
            await vi.advanceTimersByTimeAsync(3100);
        });

        expect(getProductsAction).toHaveBeenCalledTimes(2);
        expect(client.getQueryData(CATALOG_KEYS.groups)).toStrictEqual(catalog.groups);

        check.mockResolvedValueOnce(new Response(null, { status: 401 }));
        await act(async () => {
            events[1].readyState = TestEventSource.CLOSED;
            events[1].dispatchEvent(new Event('error'));
            await vi.advanceTimersByTimeAsync(30_000);
        });

        expect(events).toHaveLength(2);
        expect(check).toHaveBeenCalledTimes(3);
    });

    it.each([26, 2026, 0])('announces queued consumption and addition notices in order (year: %s)', async (year) => {
        vi.useFakeTimers();
        const events = Object.assign(new EventTarget(), { close: vi.fn() });
        class TestEventSource {
            constructor() {
                return events;
            }
        }
        vi.stubGlobal('EventSource', TestEventSource);
        vi.mocked(getProductsAction).mockResolvedValue(catalog);
        mountCatalog();

        await act(async () => {
            for (const detail of [
                { kind: 'stock-consumed', name: 'Avietės', year, amount: 2, variant: '1l' },
                { kind: 'variant-added', name: 'Litras' },
                { kind: 'catalog-imported' },
            ]) {
                events.dispatchEvent(
                    new MessageEvent('catalog-change', { data: JSON.stringify({ actor: {}, detail }) })
                );
            }
            await vi.advanceTimersByTimeAsync(100);
        });
        const status = screen.getByRole('status');

        expect(status).toHaveTextContent(`Consumed ${year ? '2026 ' : ''}“Avietės”: 2 pcs. (1l)`);

        await act(() => vi.advanceTimersByTimeAsync(4700));

        expect(status).toHaveTextContent('Added variant “Litras”');

        await act(() => vi.advanceTimersByTimeAsync(4700));

        expect(status).toHaveTextContent('Imported the catalog');

        await act(() => vi.advanceTimersByTimeAsync(4700));

        expect(status).toBeEmptyDOMElement();
    });

    it('fetches again when changes arrive during an in-flight refresh', async () => {
        vi.useFakeTimers();
        const events = Object.assign(new EventTarget(), { close: vi.fn() });
        class TestEventSource {
            constructor() {
                return events;
            }
        }
        vi.stubGlobal('EventSource', TestEventSource);
        let resolveInitial!: (value: typeof catalog) => void;
        vi.mocked(getProductsAction)
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    resolveInitial = resolve;
                })
            )
            .mockResolvedValueOnce(catalog);
        const { client } = mountCatalog();

        await act(async () => {
            events.dispatchEvent(new MessageEvent('ready', { data: '{"refresh":true}' }));
            await vi.advanceTimersByTimeAsync(100);
            for (let index = 0; index < 8; index++) {
                const detail = { kind: 'category-updated', name: `Category ${index}` };
                events.dispatchEvent(
                    new MessageEvent('catalog-change', { data: JSON.stringify({ actor: {}, detail }) })
                );
            }
            resolveInitial({ ...catalog, groups: [] });
            await vi.advanceTimersByTimeAsync(200);
        });

        expect(getProductsAction).toHaveBeenCalledTimes(2);
        expect(client.getQueryData(CATALOG_KEYS.groups)).toStrictEqual(catalog.groups);
    });
});
