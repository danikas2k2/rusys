import { useCallback } from 'react';

import { isCatalogConflict } from '~/common/catalog';
import { useGetGroups } from '~/features/groups/hooks/useGetGroups';
import { trackFaroEvent } from '~/lib/observability/faro';
import { type UploadProgress } from '~/lib/utils/uploadWithProgress';
import { SchemaError, type UpdateGroup } from '~/schema';
import type { GroupEdit } from '~/schema/catalogEdits';
import { updateGroupAction } from '~/server/actions/groups';

export function useUpdateGroup(): (
    request: UpdateGroup,
    onProgress?: UploadProgress,
    expected?: GroupEdit | null
) => Promise<string | void> {
    const refresh = useGetGroups();
    return useCallback(
        async (
            request: UpdateGroup,
            _onProgress?: UploadProgress,
            expected?: GroupEdit | null
        ): Promise<string | void> => {
            const { group } = request;
            if (group) {
                trackFaroEvent('data_action', { entity: 'group', action: 'update', result: 'started' });
                let id: string | undefined;
                try {
                    const result = await (expected === undefined
                        ? updateGroupAction(request)
                        : updateGroupAction(request, expected));
                    if (isCatalogConflict(result)) {
                        await refresh();
                        throw new Error(SchemaError.ConcurrentEdit);
                    }
                    if (result?.imageUnavailable) {
                        await refresh();
                        throw Object.assign(new Error(SchemaError.ImageUnavailable), { id: result.id });
                    }
                    trackFaroEvent('data_action', { entity: 'group', action: 'update', result: 'success' });
                    id = result?.id;
                } catch (error) {
                    trackFaroEvent('data_action', { entity: 'group', action: 'update', result: 'error' });
                    throw error;
                }
                await refresh();
                return id;
            }
        },
        [refresh]
    );
}
