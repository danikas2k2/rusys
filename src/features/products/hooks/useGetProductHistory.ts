import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { matchesProduct, productKeyParts } from '~/common/catalog';
import { getHistoryRevision } from '~/features/products/hooks/historyCache';
import type { Product, ProductYearIdentity } from '~/schema';
import { getProductHistory } from '~/server/actions/products';
import { CATALOG_KEYS } from '~/store/catalog';

const historyGeneration = new WeakMap<QueryClient, Map<string, number>>();
const historyKey = (request: ProductYearIdentity) => JSON.stringify([...productKeyParts(request), request.year]);

export function invalidatePendingProductHistory(client: QueryClient, identity: ProductYearIdentity): void {
    const generations = historyGeneration.get(client) ?? new Map<string, number>();
    const key = historyKey(identity);
    generations.set(key, (generations.get(key) ?? 0) + 1);
    historyGeneration.set(client, generations);
}

export function useGetProductHistory({ group, name, productId, year }: ProductYearIdentity): () => Promise<void> {
    const client = useQueryClient();
    return useCallback(async (): Promise<void> => {
        if (!group || !name) {
            return;
        }
        const request = { group, name, ...(productId ? { productId } : {}), year };
        const key = historyKey(request);
        const requestRevision = getHistoryRevision(client, request);
        const generation = historyGeneration.get(client)?.get(key) ?? 0;
        const history = await getProductHistory(request);
        if (
            (historyGeneration.get(client)?.get(key) ?? 0) !== generation ||
            getHistoryRevision(client, request) !== requestRevision
        ) {
            return;
        }
        client.setQueryData<readonly Product[]>(CATALOG_KEYS.products, (products) =>
            products?.map((product) =>
                matchesProduct(product, request)
                    ? { ...product, history: { ...product.history, [year]: history } }
                    : product
            )
        );
    }, [client, group, name, productId, year]);
}
