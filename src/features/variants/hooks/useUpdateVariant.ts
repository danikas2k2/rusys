import { useCallback } from 'react';

import { isCatalogConflict } from '~/common/catalog';
import { useGetVariants } from '~/features/variants/hooks/useGetVariants';
import { trackFaroEvent } from '~/lib/observability/faro';
import { SchemaError, type UpdateVariant } from '~/schema';
import type { VariantEdit } from '~/schema/catalogEdits';
import { updateVariantAction } from '~/server/actions/variants';

export function useUpdateVariant(): (request: UpdateVariant, expected?: VariantEdit | null) => Promise<string | void> {
    const refresh = useGetVariants();
    return useCallback(
        async (request: UpdateVariant, expected?: VariantEdit | null): Promise<string | void> => {
            const { group, variant } = request;
            if (group && variant) {
                trackFaroEvent('data_action', { entity: 'variant', action: 'update', result: 'started' });
                let id: string | void;
                try {
                    const result = await (expected === undefined
                        ? updateVariantAction(request)
                        : updateVariantAction(request, expected));
                    if (isCatalogConflict(result)) {
                        await refresh();
                        throw new Error(SchemaError.ConcurrentEdit);
                    }
                    id = result;
                    trackFaroEvent('data_action', { entity: 'variant', action: 'update', result: 'success' });
                } catch (error) {
                    trackFaroEvent('data_action', { entity: 'variant', action: 'update', result: 'error' });
                    throw error;
                }
                await refresh();
                return id;
            }
        },
        [refresh]
    );
}
