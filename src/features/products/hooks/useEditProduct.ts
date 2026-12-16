import { useCallback } from 'react';

import { isCatalogConflict } from '~/common/catalog';
import { useGetProducts } from '~/features/products/hooks/useGetProducts';
import { trackFaroEvent } from '~/lib/observability/faro';
import type { ProductEditRequest } from '~/schema/productEdit';
import { editProductAction } from '~/server/actions/editProduct';

export function useEditProduct(): typeof editProductAction {
    const refresh = useGetProducts();
    return useCallback(
        async (request: ProductEditRequest) => {
            const action =
                request.source.group !== request.target.group
                    ? 'move'
                    : request.source.name !== request.target.name
                      ? 'rename'
                      : 'update';
            trackFaroEvent('data_action', { entity: 'product', action, result: 'started' });
            try {
                const result = await editProductAction(request);
                await refresh();
                if (
                    !isCatalogConflict(result) &&
                    !result?.imageUnavailable &&
                    request.target.image?.startsWith('upload:')
                ) {
                    trackFaroEvent('image_uploaded');
                }
                trackFaroEvent('data_action', { entity: 'product', action, result: result ? 'error' : 'success' });
                return result;
            } catch (error) {
                trackFaroEvent('data_action', { entity: 'product', action, result: 'error' });
                throw error;
            }
        },
        [refresh]
    );
}
