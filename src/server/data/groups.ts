import { ObjectId, type ClientSession } from 'mongodb';

import { SchemaError, type Group, type RenameGroup, type UpdateGroup } from '~/schema';
import type { DeferImageDeletion } from '~/server/data/resolveImage';
import { getImageFieldUpdate, handleDuplicate, hasEffect } from '~/server/data/utils';
import { db } from '~/server/db';

const rejectDuplicateGroup = (cause: unknown): never =>
    handleDuplicate(cause, () => {
        throw new Error(SchemaError.CategoryAlreadyExists);
    });

export const getGroups = async (session: ClientSession, includeIds = false): Promise<readonly Group[]> =>
    (await db())
        .collection<Group>('groups')
        .find(
            { archivedAt: { $exists: false } },
            {
                ...(includeIds ? {} : { projection: { _id: 0 } }),
                sort: { order: 1, group: 1 },
                session,
            }
        )
        .toArray()
        .then((groups) =>
            includeIds ? groups.map(({ _id, ...group }) => ({ ...group, id: _id.toString() })) : groups
        );

export async function getGroup(
    group: string,
    session: ClientSession,
    id?: string,
    includeId = false
): Promise<Readonly<Group> | null> {
    const found = await (
        await db()
    )
        .collection<Group>('groups')
        .findOne(
            { ...(id ? { _id: new ObjectId(id) } : { group }), archivedAt: { $exists: false } },
            { ...(includeId ? {} : { projection: { _id: 0 } }), session }
        );
    if (!found) {
        return null;
    }
    const { _id, ...result } = found;
    return includeId ? { ...result, id: _id.toString() } : result;
}

export async function updateGroup(
    { group, id, ...update }: UpdateGroup,
    session: ClientSession,
    defer?: DeferImageDeletion
): Promise<boolean> {
    if (!group) {
        return false;
    }

    const col = (await db()).collection<Group>('groups');
    const current = await col.findOne(id ? { _id: new ObjectId(id), archivedAt: { $exists: false } } : { group }, {
        session,
    });
    if (id && !current) {
        return false;
    }
    const fieldUpdate = await getImageFieldUpdate(current, update.image, defer);
    const $set = {
        annual: update.annual ?? current?.annual ?? true,
        review: update.review ?? current?.review ?? false,
        ...fieldUpdate?.$set,
    };
    return current?.order != null
        ? col
              .updateOne(
                  { _id: current._id },
                  {
                      $set,
                      $unset: { archivedAt: 1, ...fieldUpdate?.$unset },
                  },
                  { session }
              )
              .then((result) => !!result.matchedCount || hasEffect(result))
        : col
              .aggregate([{ $group: { _id: null, order: { $max: '$order' } } }], { session })
              .next()
              .then((found) =>
                  col.insertOne(
                      {
                          group,
                          order: found ? found.order + 1 : 0,
                          ...$set,
                      },
                      { session }
                  )
              )
              .then(hasEffect)
              .catch(rejectDuplicateGroup);
}

export async function renameGroup(
    { group, id, targetGroup, ...update }: RenameGroup,
    session: ClientSession,
    defer?: DeferImageDeletion
): Promise<boolean> {
    if (!group || !targetGroup || group === targetGroup) {
        return false;
    }

    const col = (await db()).collection<Group>('groups');
    const current = await col.findOne(id ? { _id: new ObjectId(id), archivedAt: { $exists: false } } : { group }, {
        session,
    });
    if (!current) {
        return false;
    }
    const fieldUpdate = await getImageFieldUpdate(current, update.image, defer);
    return col
        .updateOne(
            { _id: current._id },
            {
                $set: {
                    group: targetGroup,
                    annual: update.annual ?? current.annual ?? true,
                    review: update.review ?? current.review ?? false,
                    ...fieldUpdate?.$set,
                },
                ...(fieldUpdate && Object.keys(fieldUpdate.$unset).length ? { $unset: fieldUpdate.$unset } : {}),
            },
            { session }
        )
        .then(hasEffect)
        .catch(rejectDuplicateGroup);
}

export const deleteGroup = async (group: string, session: ClientSession, id?: string): Promise<boolean> =>
    group
        ? (await db())
              .collection<Group>('groups')
              .updateOne(
                  { ...(id ? { _id: new ObjectId(id) } : { group }), archivedAt: { $exists: false } },
                  { $set: { archivedAt: Date.now() } },
                  { session }
              )
              .then(hasEffect)
        : false;

export async function reorderGroups(
    update: Readonly<Record<string, number>>,
    session: ClientSession,
    byId = false
): Promise<boolean> {
    if (!update) {
        return false;
    }
    const entries = Object.entries(update);
    if (!entries.length) {
        return false;
    }
    return (await db())
        .collection('groups')
        .bulkWrite(
            entries.map(([group, order]) => ({
                updateOne: {
                    filter: byId ? { _id: new ObjectId(group), archivedAt: { $exists: false } } : { group },
                    update: { $set: { order } },
                },
            })),
            { session }
        )
        .then(hasEffect);
}
