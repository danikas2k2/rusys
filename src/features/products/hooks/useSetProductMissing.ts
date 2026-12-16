import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { matchesProduct, productKeyParts } from '~/common/catalog';
import { useGetProducts } from '~/features/products/hooks/useGetProducts';
import { trackFaroEvent } from '~/lib/observability/faro';
import { runProductMutation } from '~/lib/productMutationQueue';
import { getErrorMessage } from '~/lib/utils/errors';
import type { Product, SetProductMissing } from '~/schema';
import { setProductMissingAction } from '~/server/actions/products';
import { CATALOG_KEYS } from '~/store/catalog';
import { useError } from '~/store/error/useError';

export function useSetProductMissing(): (request: SetProductMissing) => Promise<void> {
    const client = useQueryClient();
    const setError = useError((state) => state.setError);
    const refresh = useGetProducts();
    return useCallback(
        async (request: SetProductMissing): Promise<void> => {
            const { group, name, missing } = request;
            if (!group || !name) {
                return;
            }

            await runProductMutation(client, ['missing', ...productKeyParts(request)], async () => {
                const previousMissing = client
                    .getQueryData<readonly Product[]>(CATALOG_KEYS.products)
                    ?.find((product) => matchesProduct(product, request))?.missing;
                client.setQueryData<readonly Product[]>(CATALOG_KEYS.products, (products) =>
                    products?.map((product) =>
                        matchesProduct(product, request) ? { ...product, missing: missing || undefined } : product
                    )
                );

                try {
                    trackFaroEvent('data_action', { entity: 'product', action: 'set_missing', result: 'started' });
                    await setProductMissingAction(request);
                    trackFaroEvent('data_action', { entity: 'product', action: 'set_missing', result: 'success' });
                } catch (error) {
                    trackFaroEvent('data_action', { entity: 'product', action: 'set_missing', result: 'error' });
                    client.setQueryData<readonly Product[]>(CATALOG_KEYS.products, (products) =>
                        products?.map((product) => {
                            if (!matchesProduct(product, request)) {
                                return product;
                            }
                            const restored = { ...product };
                            if (previousMissing === undefined) {
                                delete restored.missing;
                            } else {
                                restored.missing = previousMissing;
                            }
                            return restored;
                        })
                    );
                    setError(getErrorMessage(error));
                    return;
                }

                try {
                    await refresh();
                } catch (error) {
                    setError(getErrorMessage(error));
                }
            });
        },
        [refresh, client, setError]
    );
}
