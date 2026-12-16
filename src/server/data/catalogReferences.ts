import { ObjectId, type ClientSession } from 'mongodb';

import { CatalogConflict } from '~/server/data/catalogConflict';
import { db } from '~/server/db';

/** Serialize writes that create references or change the product graph against catalog replacement. */
export async function lockCatalogReferences(session: ClientSession): Promise<void> {
    await (
        await db()
    )
        .collection<{ _id: string; revision: number }>('catalog_imports')
        .updateOne({ _id: 'catalog' }, { $inc: { revision: 1 } }, { upsert: true, session });
}

export async function findGroupId(
    group: string,
    session: ClientSession,
    includeArchived = false,
    expectedId?: string
): Promise<string | undefined> {
    const found = await (await db()).collection('groups').findOne(
        {
            ...(expectedId ? { _id: new ObjectId(expectedId) } : { group }),
            ...(includeArchived ? {} : { archivedAt: { $exists: false } }),
        },
        {
            projection: { _id: 1 },
            session,
        }
    );
    return found?._id.toString();
}

export async function requireActiveGroupForWrite(
    group: string,
    session: ClientSession,
    expectedId?: string
): Promise<string> {
    const groupId = await findGroupId(group, session, false, expectedId);
    if (!groupId) {
        throw new CatalogConflict();
    }
    return groupId;
}

export async function findVariantIds(
    groupId: string,
    names: readonly string[],
    session: ClientSession,
    includeArchived = false
): Promise<Map<string, string>> {
    const variants = await (
        await db()
    )
        .collection<{ variant: string }>('variants')
        .find(
            { groupId, variant: { $in: names }, ...(includeArchived ? {} : { archivedAt: { $exists: false } }) },
            {
                projection: { _id: 1, variant: 1 },
                session,
            }
        )
        .toArray();
    return new Map(variants.map(({ _id, variant }) => [variant, _id.toString()]));
}

export async function findVariantNames(ids: readonly string[], session: ClientSession): Promise<Map<string, string>> {
    const variants = await (
        await db()
    )
        .collection<{ variant: string }>('variants')
        .find(
            { _id: { $in: ids.map((id) => new ObjectId(id)) } },
            {
                projection: { _id: 1, variant: 1 },
                session,
            }
        )
        .toArray();
    return new Map(variants.map(({ _id, variant }) => [_id.toString(), variant]));
}
