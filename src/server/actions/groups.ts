'use server';

import equal from 'fast-deep-equal';
import type { ClientSession } from 'mongodb';

import type { CatalogConflictResult } from '~/common/catalog';
import {
    deleteGroupSchema,
    renameGroupSchema,
    reorderGroupsSchema,
    updateGroupSchema,
    type DeleteGroup,
    type Group,
    type RenameGroup,
    type ReorderGroups,
    type UpdateGroup,
} from '~/schema';
import { groupEdit, groupEditSchema, type GroupEdit } from '~/schema/catalogEdits';
import { requireSession } from '~/server/auth/session';
import { withinCatalogMutation } from '~/server/data/catalogChanges';
import { CatalogConflict, reportCatalogConflict } from '~/server/data/catalogConflict';
import { deleteGroup, getGroup, getGroups, renameGroup, reorderGroups, updateGroup } from '~/server/data/groups';
import { withDeferredImageDeletion } from '~/server/data/resolveImage';
import { withStagedImage, type ImageActionResult } from '~/server/data/stagedImages';
import { assertSuccess } from '~/server/data/utils';
import { withinTransaction } from '~/server/db';

type GroupUpdateResult = { id?: string; imageUnavailable?: true } | undefined;

export async function getGroupsAction(): Promise<readonly Group[]> {
    await requireSession();
    return withinTransaction((session) => getGroups(session, true));
}

async function requireExpectedGroup(
    { group, id }: UpdateGroup,
    expected: GroupEdit | null | undefined,
    session: ClientSession
) {
    if (expected !== undefined || id) {
        const found = id ? await getGroup(group, session, id) : await getGroup(group, session);
        if (
            (id && found?.group !== group) ||
            (expected !== undefined && !equal(found ? groupEdit(found) : null, expected))
        ) {
            throw new CatalogConflict();
        }
    }
}

export async function updateGroupAction(
    request: UpdateGroup,
    expected?: GroupEdit | null
): Promise<GroupUpdateResult | CatalogConflictResult> {
    const profile = await requireSession();
    const parsed = updateGroupSchema.parse(request);
    const base = expected === undefined ? undefined : groupEditSchema.nullable().parse(expected);
    return reportCatalogConflict(base !== undefined || !!parsed.id, async () => {
        let id = parsed.id;
        const result = await withStagedImage(parsed, profile?.email ?? '', (resolved) =>
            withDeferredImageDeletion(async (defer) => {
                await withinCatalogMutation(
                    profile,
                    { kind: 'category-updated', name: parsed.group },
                    async (session) => {
                        await requireExpectedGroup(parsed, base, session);
                        const changed = await updateGroup(resolved, session, defer);
                        if (changed && base === null) {
                            id = (await getGroup(parsed.group, session, undefined, true))?.id;
                        }
                        return changed;
                    }
                ).then(assertSuccess);
            })
        );
        return id ? { ...result, id } : result;
    });
}

export async function renameGroupAction(
    request: RenameGroup,
    expected?: GroupEdit
): Promise<ImageActionResult | CatalogConflictResult> {
    const profile = await requireSession();
    const parsed = renameGroupSchema.parse(request);
    const base = expected === undefined ? undefined : groupEditSchema.parse(expected);
    return reportCatalogConflict(base !== undefined || !!parsed.id, () =>
        withStagedImage(parsed, profile?.email ?? '', (resolved) =>
            withDeferredImageDeletion(async (defer) => {
                await withinCatalogMutation(
                    profile,
                    parsed.group === parsed.targetGroup
                        ? { kind: 'category-updated', name: parsed.group }
                        : { kind: 'category-renamed', name: parsed.group, target: parsed.targetGroup },
                    async (session) => {
                        const { group, targetGroup } = resolved;
                        await requireExpectedGroup(resolved, base, session);
                        if (group === targetGroup) {
                            return updateGroup(resolved, session, defer);
                        }
                        return renameGroup(resolved, session, defer);
                    }
                ).then(assertSuccess);
            })
        )
    );
}

export async function deleteGroupAction(request: DeleteGroup): Promise<void> {
    const profile = await requireSession();
    const { group, id } = deleteGroupSchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'category-updated', name: group }, (session) =>
        id ? deleteGroup(group, session, id) : deleteGroup(group, session)
    ).then(assertSuccess);
}

export async function reorderGroupsAction(request: ReorderGroups): Promise<void> {
    const profile = await requireSession();
    const { groups, byId } = reorderGroupsSchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'catalog-updated' }, (session) =>
        byId ? reorderGroups(groups, session, true) : reorderGroups(groups, session)
    ).then(assertSuccess);
}
