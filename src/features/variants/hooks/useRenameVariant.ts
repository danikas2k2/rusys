import { useCallback } from 'react';

import { isCatalogConflict } from '~/common/catalog';
import { useGetVariants } from '~/features/variants/hooks/useGetVariants';
import { trackFaroEvent } from '~/lib/observability/faro';
import { SchemaError, type RenameVariant } from '~/schema';
import type { VariantEdit } from '~/schema/catalogEdits';
import { renameVariantAction } from '~/server/actions/variants';

export function useRenameVariant(): (request: RenameVariant, expected?: VariantEdit) => Promise<void> {
    const refresh = useGetVariants();
    return useCallback(
        async (request: RenameVariant, expected?: VariantEdit): Promise<void> => {
            const { group, variant, targetVariant } = request;
            if (group && variant && targetVariant && variant !== targetVariant) {
                trackFaroEvent('data_action', { entity: 'variant', action: 'rename', result: 'started' });
                try {
                    const result = await (expected === undefined
                        ? renameVariantAction(request)
                        : renameVariantAction(request, expected));
                    if (isCatalogConflict(result)) {
                        await refresh();
                        throw new Error(SchemaError.ConcurrentEdit);
                    }
                    trackFaroEvent('data_action', { entity: 'variant', action: 'rename', result: 'success' });
                } catch (error) {
                    trackFaroEvent('data_action', { entity: 'variant', action: 'rename', result: 'error' });
                    throw error;
                }
                await refresh();
            }
        },
        [refresh]
    );
}
