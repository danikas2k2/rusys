import { ObjectId, type ClientSession } from 'mongodb';

import { SchemaError, type CopyVariant, type RenameVariant, type UpdateVariant, type Variant } from '~/schema';
import { findGroupId, lockCatalogReferences } from '~/server/data/catalogReferences';
import { handleDuplicate, hasEffect } from '~/server/data/utils';
import { db } from '~/server/db';

export type StoredVariant = Omit<Variant, 'id' | 'group' | 'used'> & { groupId: string };

const rejectDuplicateVariant = (cause: unknown): never =>
    handleDuplicate(cause, () => {
        throw new Error(SchemaError.VariantAlreadyExists);
    });

export async function getVariants(session: ClientSession, includeIds = false): Promise<readonly Variant[]> {
    const matchGroup = { $eq: ['$groupId', '$$groupId'] };
    const combineUpdatesYears = {
        input: { $ifNull: ['$updates.years', []] },
        initialValue: [],
        in: { $concatArrays: ['$$value', '$$this'] },
    };
    const matchVariant = {
        $reduce: {
            input: { $concatArrays: [{ $ifNull: ['$years', []] }, { $reduce: combineUpdatesYears }] },
            initialValue: false,
            in: { $or: ['$$value', { $in: ['$$variantId', { $ifNull: ['$$this.amounts.variantId', []] }] }] },
        },
    };
    return (await db())
        .collection('variants')
        .aggregate<Variant>(
            [
                { $match: { archivedAt: { $exists: false } } },
                {
                    $lookup: {
                        from: 'groups',
                        let: { groupId: '$groupId' },
                        pipeline: [
                            {
                                $match: {
                                    $expr: { $eq: [{ $toString: '$_id' }, '$$groupId'] },
                                    archivedAt: { $exists: false },
                                },
                            },
                        ],
                        as: 'activeGroup',
                    },
                },
                { $match: { 'activeGroup.0': { $exists: true } } },
                {
                    $lookup: {
                        from: 'products',
                        let: { groupId: '$groupId', variantId: { $toString: '$_id' } },
                        pipeline: [{ $match: { $expr: { $and: [matchGroup, matchVariant] } } }],
                        as: 'used',
                    },
                },
                {
                    $addFields: {
                        group: { $arrayElemAt: ['$activeGroup.group', 0] },
                        used: { $gt: [{ $size: '$used' }, 0] },
                        ...(includeIds && { id: { $toString: '$_id' } }),
                    },
                },
                { $project: { _id: 0, activeGroup: 0, ...(!includeIds && { groupId: 0 }) } },
                { $sort: { group: 1, order: 1 } },
            ],
            { session }
        )
        .toArray();
}

export async function getVariant(
    group: string,
    variant: string,
    session: ClientSession,
    id?: string,
    expectedGroupId?: string
): Promise<Readonly<Variant> | null> {
    const groupId = await findGroupId(group, session, false, expectedGroupId);
    if (!groupId) {
        return null;
    }
    const found = await (
        await db()
    )
        .collection<StoredVariant>('variants')
        .findOne<Omit<Variant, 'group'> & { _id?: ObjectId }>(
            { groupId, ...(id ? { _id: new ObjectId(id) } : { variant }), archivedAt: { $exists: false } },
            { projection: { ...(!expectedGroupId && { _id: 0 }), groupId: 0 }, session }
        );
    if (!found) {
        return null;
    }
    const { _id, ...result } = found;
    return { ...result, group, ...(_id && { id: _id.toString() }) };
}

export async function updateVariant(
    { group, variant, id, groupId: expectedGroupId, ...update }: UpdateVariant,
    session: ClientSession
): Promise<boolean> {
    if (!group || !variant) {
        return false;
    }
    await lockCatalogReferences(session);
    const groupId = await findGroupId(group, session, false, expectedGroupId);
    if (!groupId) {
        return false;
    }
    const col = (await db()).collection<StoredVariant>('variants');
    const current = await col.findOne(
        { groupId, ...(id ? { _id: new ObjectId(id), archivedAt: { $exists: false } } : { variant }) },
        { session }
    );
    if (id && !current) {
        return false;
    }
    const $set: Partial<Variant> = {};
    const $unset: Partial<Record<keyof Variant, 1>> = { archivedAt: 1 };
    if (update.order !== undefined) {
        $set.order = update.order;
    }
    if (update.suffix !== undefined) {
        if (update.suffix) {
            $set.suffix = update.suffix;
        } else {
            $unset.suffix = 1;
        }
    }
    if (update.count !== undefined) {
        $set.count = update.count;
    }
    if (update.units !== undefined) {
        $set.units = update.units;
    }
    if (current) {
        return col.updateOne({ _id: current._id }, { $set, $unset }, { session }).then(hasEffect);
    }
    const next = await col
        .aggregate([{ $match: { groupId } }, { $group: { _id: null, order: { $max: '$order' } } }], { session })
        .next();
    return col
        .insertOne({ groupId, variant, order: next ? next.order + 1 : 0, ...$set }, { session })
        .then(hasEffect)
        .catch(rejectDuplicateVariant);
}

export async function renameVariant(
    {
        group,
        variant,
        id,
        groupId: expectedGroupId,
        targetVariant: newVariant,
        order,
        suffix,
        count,
        units,
    }: RenameVariant,
    session: ClientSession
): Promise<boolean> {
    if (!group || !variant || !newVariant || variant === newVariant) {
        return false;
    }

    const groupId = await findGroupId(group, session, false, expectedGroupId);
    const col = (await db()).collection<StoredVariant>('variants');
    const current = groupId
        ? await col.findOne(
              { groupId, ...(id ? { _id: new ObjectId(id) } : { variant }), archivedAt: { $exists: false } },
              { session }
          )
        : null;
    if (!current) {
        throw new Error(SchemaError.NotFound);
    }
    const $set: Partial<Variant> = { variant: newVariant };
    const $unset: Partial<Record<keyof Variant, 1>> = {};
    if (order !== undefined) {
        $set.order = order;
    }
    if (suffix !== undefined) {
        if (suffix) {
            $set.suffix = suffix;
        } else {
            $unset.suffix = 1;
        }
    }
    if (count !== undefined) {
        $set.count = count;
    }
    if (units !== undefined) {
        $set.units = units;
    }
    return col
        .updateOne({ _id: current._id }, { $set, $unset }, { session })
        .then(hasEffect)
        .catch(rejectDuplicateVariant);
}

export async function copyVariant(
    {
        group,
        variant,
        id,
        groupId: expectedGroupId,
        targetGroup,
        targetGroupId: expectedTargetGroupId,
        targetVariant,
        order,
        suffix,
        count,
        units,
    }: CopyVariant,
    session: ClientSession
): Promise<boolean> {
    if (!group || !variant || !targetGroup || (!expectedGroupId && !expectedTargetGroupId && group === targetGroup)) {
        return false;
    }
    await lockCatalogReferences(session);
    const groupId = await findGroupId(group, session, false, expectedGroupId);
    const targetGroupId = await findGroupId(targetGroup, session, false, expectedTargetGroupId);
    if (!groupId || !targetGroupId || groupId === targetGroupId) {
        return false;
    }
    const col = (await db()).collection<StoredVariant>('variants');
    const found = await col.findOne<StoredVariant>(
        { groupId, ...(id ? { _id: new ObjectId(id) } : { variant }), archivedAt: { $exists: false } },
        { projection: { _id: 0 }, session }
    );
    if (!found) {
        return false;
    }
    const copied: StoredVariant = {
        ...found,
        groupId: targetGroupId,
        variant: targetVariant ?? found.variant,
        order: order ?? found.order,
    };
    if (suffix) {
        copied.suffix = suffix;
    } else if (suffix !== undefined) {
        delete copied.suffix;
    }
    if (count != null) {
        copied.count = count;
    }
    if (units) {
        copied.units = units;
    }
    return col.insertOne(copied, { session }).then(hasEffect).catch(rejectDuplicateVariant);
}

export async function copyVariants(
    group: string,
    newGroup: string,
    variants: readonly string[],
    session: ClientSession,
    expected?: { groupId: string; targetGroupId: string }
): Promise<boolean> {
    if (!group || !newGroup || (!expected && group === newGroup) || !variants.length) {
        return false;
    }

    await lockCatalogReferences(session);
    const groupId = await findGroupId(group, session, false, expected?.groupId);
    const targetGroupId = await findGroupId(newGroup, session, false, expected?.targetGroupId);
    if (!groupId || !targetGroupId || groupId === targetGroupId) {
        return false;
    }
    const col = (await db()).collection<StoredVariant>('variants');
    const existingVariants = (
        await col
            .find(
                { groupId: targetGroupId, variant: { $in: variants } },
                { projection: { _id: 0, variant: 1 }, session }
            )
            .toArray()
    ).map((v) => v.variant);

    const missingVariants = variants.filter((v) => !existingVariants.includes(v));
    if (!missingVariants.length) {
        return false;
    }

    const copyingVariants = await col
        .find({ groupId, variant: { $in: missingVariants } }, { projection: { _id: 0 }, session })
        .toArray();
    if (!copyingVariants.length) {
        return false;
    }

    return col
        .insertMany(
            copyingVariants.map((v) => ({ ...v, groupId: targetGroupId })),
            { session }
        )
        .then(hasEffect)
        .catch(rejectDuplicateVariant);
}

export async function deleteVariant(
    group: string,
    variant: string,
    session: ClientSession,
    id?: string,
    expectedGroupId?: string
): Promise<boolean> {
    const groupId = group && variant ? await findGroupId(group, session, false, expectedGroupId) : undefined;
    if (!groupId) {
        return false;
    }
    return (await db())
        .collection<StoredVariant>('variants')
        .updateOne(
            { groupId, ...(id ? { _id: new ObjectId(id) } : { variant }), archivedAt: { $exists: false } },
            { $set: { archivedAt: Date.now() } },
            { session }
        )
        .then(hasEffect);
}

export async function reorderVariants(
    group: string,
    update: Readonly<Record<string, number>> | undefined,
    session: ClientSession,
    expectedGroupId?: string,
    byId = false
): Promise<boolean> {
    if (!group || !update) {
        return false;
    }
    const entries = Object.entries(update);
    if (!entries.length) {
        return false;
    }
    const groupId = await findGroupId(group, session, false, expectedGroupId);
    if (!groupId) {
        return false;
    }
    const col = (await db()).collection<StoredVariant>('variants');
    return col
        .bulkWrite(
            entries.map(([variant, order]) => ({
                updateOne: {
                    filter: {
                        groupId,
                        ...(byId ? { _id: new ObjectId(variant), archivedAt: { $exists: false } } : { variant }),
                    },
                    update: { $set: { order } },
                },
            })),
            { session }
        )
        .then(hasEffect);
}
