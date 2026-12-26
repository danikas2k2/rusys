import { Avatar, Group, Paper, Portal, Text, Transition } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import React, { useEffect, useState } from 'react';

import type { CatalogChange, CatalogChangeDetail } from '~/common/catalogChanges';
import { invalidateCatalogHistories } from '~/features/products/hooks/historyCache';
import { getProductsAction } from '~/server/actions/products';
import { setCatalogData } from '~/store/catalog';

import './CatalogEvents.css';

function describe(detail: CatalogChangeDetail, t: ReturnType<typeof useTranslations<'catalogChanges'>>): string {
    switch (detail.kind) {
        case 'category-renamed':
        case 'variant-renamed':
            return t(detail.kind, { name: detail.name, target: detail.target });
        case 'stock-consumed':
            return t(detail.kind, {
                name: detail.name,
                year: detail.year ? String(detail.year < 100 ? 2000 + detail.year : detail.year) : '',
                variant: detail.variant,
                amount: detail.amount,
            });
        case 'category-updated':
        case 'variant-added':
        case 'variant-updated':
        case 'product-updated':
        case 'stock-updated':
            return t(detail.kind, { name: detail.name });
        default:
            return t(detail.kind);
    }
}

function CatalogNotice({ change }: { change: CatalogChange }) {
    const t = useTranslations('catalogChanges');
    return (
        <Group wrap="nowrap" gap="sm">
            <Avatar src={change.actor.picture} alt="" name={change.actor.name} size="sm" aria-hidden="true" />
            <div data-catalog-event-description>
                {change.actor.name && (
                    <Text size="xs" truncate>
                        {change.actor.name}
                    </Text>
                )}
                <Text size="sm" lineClamp={3}>
                    {describe(change.detail, t)}
                </Text>
            </div>
        </Group>
    );
}

export function CatalogEvents() {
    const client = useQueryClient();
    const [notice, setNotice] = useState<CatalogChange>();
    const [visible, setVisible] = useState(false);

    useEffect(() => {
        if (typeof EventSource === 'undefined') {
            return;
        }
        let source: EventSource;
        let active = true;
        let pending = false;
        let refreshing = false;
        let refreshTimer: ReturnType<typeof setTimeout> | undefined;
        let noticeTimer: ReturnType<typeof setTimeout> | undefined;
        let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
        const queue: CatalogChange[] = [];

        function showNext() {
            const change = queue.shift();
            if (!change) {
                noticeTimer = undefined;
                return;
            }
            setNotice(change);
            setVisible(true);
            noticeTimer = setTimeout(() => {
                setVisible(false);
                noticeTimer = setTimeout(showNext, 200);
            }, 4500);
        }

        async function refresh() {
            refreshTimer = undefined;
            pending = false;
            refreshing = true;
            let retry = false;
            try {
                const data = await getProductsAction();
                if (active) {
                    invalidateCatalogHistories(client);
                    setCatalogData(client, data);
                }
            } catch {
                pending = true;
                retry = true;
            } finally {
                refreshing = false;
                if (active && pending) {
                    refreshTimer = setTimeout(refresh, retry ? 3000 : 100);
                }
            }
        }

        function scheduleRefresh() {
            pending = true;
            if (!refreshing && refreshTimer === undefined) {
                refreshTimer = setTimeout(refresh, 100);
            }
        }

        function onChange(event: MessageEvent<string>) {
            scheduleRefresh();
            const change = JSON.parse(event.data) as CatalogChange;
            queue.push(change);
            if (queue.length > 5) {
                queue.shift();
            }
            if (noticeTimer === undefined) {
                showNext();
            }
        }

        async function reconnect() {
            try {
                const response = await fetch('/api/v1/offline/identity', { cache: 'no-store' });
                if (!active || response.status === 401) {
                    return;
                }
                if (!response.ok) {
                    throw new Error('Session check failed');
                }
                connect();
            } catch {
                if (active) {
                    reconnectTimer = setTimeout(reconnect, 15_000);
                }
            }
        }

        function connect() {
            // This route is outside the service worker's offline API cache.
            source = new EventSource('/api/catalog/events');
            source.addEventListener('ready', (event: MessageEvent<string>) => {
                if (JSON.parse(event.data).refresh) {
                    scheduleRefresh();
                }
            });
            source.addEventListener('catalog-change', onChange);
            source.addEventListener('catalog-refresh', scheduleRefresh);
            source.addEventListener('error', () => {
                if (source.readyState === EventSource.CLOSED) {
                    reconnectTimer = setTimeout(reconnect, 15_000);
                }
            });
        }

        connect();
        return () => {
            active = false;
            source.close();
            clearTimeout(refreshTimer);
            clearTimeout(noticeTimer);
            clearTimeout(reconnectTimer);
        };
    }, [client]);

    return (
        <Portal>
            <div className="catalog-events" role="status" aria-live="polite" aria-atomic="true">
                <Transition mounted={visible} transition="slide-down" duration={180}>
                    {(style) => (
                        <Paper withBorder shadow="md" radius="md" p="sm" style={style}>
                            {notice && <CatalogNotice change={notice} />}
                        </Paper>
                    )}
                </Transition>
            </div>
        </Portal>
    );
}
