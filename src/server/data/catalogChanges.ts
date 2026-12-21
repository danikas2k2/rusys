import type { ClientSession } from 'mongodb';

import type { CatalogChange, CatalogChangeDetail } from '~/common/catalogChanges';
import { db, withinTransaction } from '~/server/db';
import type { Profile } from '~/store/profile/types';

export const CATALOG_CHANGES_COLLECTION = 'recentChanges';

export async function recordCatalogChange(
    profile: Profile,
    detail: CatalogChangeDetail,
    session: ClientSession
): Promise<void> {
    const { name, picture } = profile;
    await (
        await db()
    )
        .collection<CatalogChange & { expiresAt: Date }>(CATALOG_CHANGES_COLLECTION)
        .insertOne(
            { actor: { name, picture }, detail, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) },
            { session, ignoreUndefined: true }
        );
}

export function withinCatalogMutation(
    profile: Profile,
    detail: CatalogChangeDetail | (() => CatalogChangeDetail),
    mutate: (session: ClientSession) => Promise<boolean>
): Promise<boolean> {
    return withinTransaction(async (session) => {
        const changed = await mutate(session);
        if (changed) {
            await recordCatalogChange(profile, typeof detail === 'function' ? detail() : detail, session);
        }
        return changed;
    });
}
