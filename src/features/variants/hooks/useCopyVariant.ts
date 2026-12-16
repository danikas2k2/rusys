import { useCallback } from 'react';

import { isCatalogConflict } from '~/common/catalog';
import { useGetVariants } from '~/features/variants/hooks/useGetVariants';
import { trackFaroEvent } from '~/lib/observability/faro';
import { SchemaError, type CopyVariant } from '~/schema';
import type { VariantEdit } from '~/schema/catalogEdits';
import { copyVariantAction } from '~/server/actions/variants';

export function useCopyVariant(): (request: CopyVariant, expected?: VariantEdit) => Promise<void> {
    const refresh = useGetVariants();
    return useCallback(
        async (request: CopyVariant, expected?: VariantEdit): Promise<void> => {
            const { group, variant, targetGroup, targetVariant } = request;
            if (
                group &&
                variant &&
                targetGroup &&
                (group !== targetGroup || (targetVariant && variant !== targetVariant))
            ) {
                trackFaroEvent('data_action', { entity: 'variant', action: 'copy', result: 'started' });
                try {
                    const result = await (expected === undefined
                        ? copyVariantAction(request)
                        : copyVariantAction(request, expected));
                    if (isCatalogConflict(result)) {
                        await refresh();
                        throw new Error(SchemaError.ConcurrentEdit);
                    }
                    trackFaroEvent('data_action', { entity: 'variant', action: 'copy', result: 'success' });
                } catch (error) {
                    trackFaroEvent('data_action', { entity: 'variant', action: 'copy', result: 'error' });
                    throw error;
                }
                await refresh();
            }
        },
        [refresh]
    );
}
