'use server';

import equal from 'fast-deep-equal';
import type { ClientSession } from 'mongodb';

import type { CatalogConflictResult } from '~/common/catalog';
import {
    copyVariantSchema,
    deleteVariantSchema,
    renameVariantSchema,
    reorderVariantsSchema,
    updateVariantSchema,
    type CopyVariant,
    type DeleteVariant,
    type RenameVariant,
    type ReorderVariants,
    type UpdateVariant,
} from '~/schema';
import { variantEdit, variantEditSchema, type VariantEdit } from '~/schema/catalogEdits';
import { requireSession } from '~/server/auth/session';
import { withinCatalogMutation } from '~/server/data/catalogChanges';
import { CatalogConflict, reportCatalogConflict } from '~/server/data/catalogConflict';
import { requireActiveGroupForWrite } from '~/server/data/catalogReferences';
import { getGroups } from '~/server/data/groups';
import { assertSuccess } from '~/server/data/utils';
import {
    copyVariant,
    deleteVariant,
    getVariant,
    getVariants,
    renameVariant,
    reorderVariants,
    updateVariant,
} from '~/server/data/variants';
import { withinTransaction } from '~/server/db';

export async function getVariantsAction() {
    await requireSession();
    return withinTransaction(async (session) => {
        const groups = await getGroups(session, true);
        const variants = await getVariants(session, true);
        return { groups, variants };
    });
}

function findRequestedVariant({ group, variant, id, groupId }: UpdateVariant, session: ClientSession) {
    return id || groupId ? getVariant(group, variant, session, id, groupId) : getVariant(group, variant, session);
}

export async function updateVariantAction(
    request: UpdateVariant,
    expected?: VariantEdit | null
): Promise<string | void | CatalogConflictResult> {
    const profile = await requireSession();
    const parsed = updateVariantSchema.parse(request);
    const base = expected === undefined ? undefined : variantEditSchema.nullable().parse(expected);
    let exists = false;
    return reportCatalogConflict(base !== undefined || !!parsed.id || !!parsed.groupId, async () => {
        let id = parsed.id;
        await withinCatalogMutation(
            profile,
            () => ({ kind: exists ? 'variant-updated' : 'variant-added', name: parsed.variant }),
            async (session) => {
                const found = await findRequestedVariant(parsed, session);
                exists = !!found;
                if (
                    (parsed.id && found?.variant !== parsed.variant) ||
                    (base !== undefined && !equal(found ? variantEdit(found) : null, base))
                ) {
                    throw new CatalogConflict();
                }
                if (base !== undefined || parsed.groupId) {
                    if (parsed.groupId) {
                        await requireActiveGroupForWrite(parsed.group, session, parsed.groupId);
                    } else {
                        await requireActiveGroupForWrite(parsed.group, session);
                    }
                }
                const changed = await updateVariant(parsed, session);
                if (changed && base === null && parsed.groupId) {
                    id = (await findRequestedVariant(parsed, session))?.id;
                }
                return changed;
            }
        ).then(assertSuccess);
        return id;
    });
}

export async function renameVariantAction(
    request: RenameVariant,
    expected?: VariantEdit
): Promise<void | CatalogConflictResult> {
    const profile = await requireSession();
    const parsed = renameVariantSchema.parse(request);
    const base = expected === undefined ? undefined : variantEditSchema.parse(expected);
    return reportCatalogConflict(base !== undefined || !!parsed.id, () =>
        withinCatalogMutation(
            profile,
            parsed.variant === parsed.targetVariant
                ? { kind: 'variant-updated', name: parsed.variant }
                : { kind: 'variant-renamed', name: parsed.variant, target: parsed.targetVariant },
            async (session) => {
                const { variant, targetVariant } = parsed;
                if (base !== undefined || parsed.id) {
                    const found = await findRequestedVariant(parsed, session);
                    if (
                        !found ||
                        (parsed.id && found.variant !== variant) ||
                        (base !== undefined && !equal(variantEdit(found), base))
                    ) {
                        throw new CatalogConflict();
                    }
                }
                if (variant === targetVariant) {
                    return updateVariant(parsed, session);
                }
                return renameVariant(parsed, session);
            }
        ).then(assertSuccess)
    );
}

export async function copyVariantAction(
    request: CopyVariant,
    expected?: VariantEdit
): Promise<void | CatalogConflictResult> {
    const profile = await requireSession();
    const parsed = copyVariantSchema.parse(request);
    const base = expected === undefined ? undefined : variantEditSchema.parse(expected);
    return reportCatalogConflict(base !== undefined || !!parsed.id || !!parsed.targetGroupId, () =>
        withinCatalogMutation(
            profile,
            { kind: 'variant-added', name: parsed.targetVariant ?? parsed.variant },
            async (session) => {
                if (base !== undefined || parsed.id) {
                    const found = await findRequestedVariant(parsed, session);
                    if (
                        !found ||
                        (parsed.id && found.variant !== parsed.variant) ||
                        (base !== undefined && !equal(variantEdit(found), base))
                    ) {
                        throw new CatalogConflict();
                    }
                }
                if (parsed.targetGroupId) {
                    await requireActiveGroupForWrite(parsed.targetGroup, session, parsed.targetGroupId);
                } else if (base !== undefined) {
                    await requireActiveGroupForWrite(parsed.targetGroup, session);
                }
                return copyVariant(parsed, session);
            }
        ).then(assertSuccess)
    );
}

export async function deleteVariantAction(request: DeleteVariant): Promise<void> {
    const profile = await requireSession();
    const { group, variant, id, groupId } = deleteVariantSchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'variant-updated', name: variant }, (session) =>
        id || groupId ? deleteVariant(group, variant, session, id, groupId) : deleteVariant(group, variant, session)
    ).then(assertSuccess);
}

export async function reorderVariantsAction(request: ReorderVariants): Promise<void> {
    const profile = await requireSession();
    const { group, variants, groupId, byId } = reorderVariantsSchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'catalog-updated' }, (session) =>
        groupId || byId
            ? reorderVariants(group, variants, session, groupId, byId)
            : reorderVariants(group, variants, session)
    ).then(assertSuccess);
}
