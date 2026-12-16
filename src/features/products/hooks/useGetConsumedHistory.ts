import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { matchesProduct } from '~/common/catalog';
import { getHistoryRevision } from '~/features/products/hooks/historyCache';
import type { ProductHistory, ProductYearIdentity, Summary } from '~/schema';
import { getSummaryHistory } from '~/server/actions/summary';
import { CATALOG_KEYS } from '~/store/catalog';

export function useGetConsumedHistory(request: ProductYearIdentity): () => Promise<ProductHistory | undefined> {
    const client = useQueryClient();
    const { group, name, productId, year } = request;
    return useCallback(async (): Promise<ProductHistory | undefined> => {
        if (!group || !name || !year) {
            return;
        }
        const identity = { group, name, ...(productId ? { productId } : {}), year };
        const requestRevision = getHistoryRevision(client, identity);
        const history = await getSummaryHistory(identity);
        if (getHistoryRevision(client, identity) !== requestRevision) {
            return;
        }
        client.setQueryData<readonly Summary[]>(CATALOG_KEYS.summary, (summary = []) => {
            if (!summary.some((item) => matchesProduct(item, identity))) {
                return [
                    ...summary,
                    { group, name, ...(productId ? { id: productId } : {}), history: { [year]: history } },
                ];
            }
            return summary.map((item) =>
                matchesProduct(item, identity) ? { ...item, history: { ...item.history, [year]: history } } : item
            );
        });
        return history;
    }, [client, group, name, productId, year]);
}
