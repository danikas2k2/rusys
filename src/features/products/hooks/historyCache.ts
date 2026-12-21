import { skipToken, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { matchesProduct, productKeyParts } from '~/common/catalog';
import type { Product, ProductIdentity, Summary } from '~/schema';
import { CATALOG_KEYS } from '~/store/catalog';

const revisions = new WeakMap<QueryClient, Map<string, number>>();
const identityKey = (identity: ProductIdentity) => JSON.stringify(productKeyParts(identity));
const revisionKey = (identity: ProductIdentity) => ['history-revision', ...productKeyParts(identity)] as const;
const catalogRevisionKey = ['catalog-history-revision'] as const;

export function getHistoryRevision(client: QueryClient, identity: ProductIdentity): number {
    return (revisions.get(client)?.get(identityKey(identity)) ?? 0) + catalogRevision(client);
}

export function useHistoryRevision(identity: ProductIdentity): number {
    const client = useQueryClient();
    const { data: catalog = 0 } = useQuery({
        queryKey: catalogRevisionKey,
        queryFn: skipToken,
        enabled: false,
    });
    return (
        (useQuery({
            queryKey: revisionKey(identity),
            queryFn: skipToken,
            initialData: () => revisions.get(client)?.get(identityKey(identity)) ?? 0,
            enabled: false,
        }).data ?? 0) + Number(catalog)
    );
}

function catalogRevision(client: QueryClient): number {
    return client.getQueryData<number>(catalogRevisionKey) ?? 0;
}

function clearHistories(client: QueryClient, matches: (item: Pick<Product, 'id' | 'group' | 'name'>) => boolean): void {
    const clear = <T extends Product | Summary>(items: readonly T[] | undefined): readonly T[] | undefined =>
        items?.map((item) => {
            if (!item.history || !matches(item)) {
                return item;
            }
            const { history: _history, ...remaining } = item;
            return remaining as T;
        });
    client.setQueryData<readonly Product[]>(CATALOG_KEYS.products, clear);
    client.setQueryData<readonly Summary[]>(CATALOG_KEYS.summary, clear);
}

export function invalidateCatalogHistories(client: QueryClient): void {
    clearHistories(client, () => true);
    client.setQueryData(catalogRevisionKey, catalogRevision(client) + 1);
}

// A stock cohort can be consumed in several different periods, so invalidate every cached
// year in both views for this product, rather than guessing a matching consumption year.
export function invalidateProductHistories(client: QueryClient, identity: ProductIdentity): void {
    const values = revisions.get(client) ?? new Map<string, number>();
    const revision = (values.get(identityKey(identity)) ?? 0) + 1;
    values.set(identityKey(identity), revision);
    revisions.set(client, values);

    clearHistories(client, (item) => matchesProduct(item, identity));
    client.setQueryData(revisionKey(identity), revision);
}
