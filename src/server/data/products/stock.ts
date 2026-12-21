import { ObjectId, type AnyBulkWriteOperation, type ClientSession, type Filter, type WithId } from 'mongodb';

import { addVariantAmount, getCombinedAmounts, getVariantAmount } from '~/common/utils/amounts';
import type {
    ApplyReview,
    History,
    MoveConsumedToRecycled,
    ProductYearIdentity,
    SetAmounts,
    SetProductMissing,
    SetProductRemoving,
    TransferAmounts,
    Update,
    VariantAmount,
} from '~/schema';
import { CatalogConflict } from '~/server/data/catalogConflict';
import { findGroupId, findVariantIds } from '~/server/data/catalogReferences';
import { buildHistoryPipeline } from '~/server/data/history';
import {
    fromStoredAmount,
    fromStoredYear,
    productDisplayStages,
    productFilter,
    productRequestFilter,
    storedProducts,
    toStoredAmount,
    toStoredHistory,
    type StoredProduct,
} from '~/server/data/productStorage';
import { assertSuccess, hasEffect } from '~/server/data/utils';
import { copyVariants } from '~/server/data/variants';
import { db } from '~/server/db';

export const cleanupRecycled = ({ recycled, suspicious, home, expiresAt, ...v }: VariantAmount): VariantAmount => ({
    ...v,
    ...(recycled != null ? { recycled } : {}),
    ...(suspicious ? { suspicious } : {}),
    ...(home ? { home } : {}),
    ...(expiresAt != null ? { expiresAt } : {}),
});

export const hasAmount = (a: VariantAmount) => a.amount > 0;

function combineStockRows(rows: readonly VariantAmount[]): VariantAmount[] {
    const combined = new Map<string, VariantAmount>();
    for (const row of rows) {
        const key = JSON.stringify([
            row.variant,
            !!row.suspicious,
            !!row.home,
            row.expiresAt === undefined ? '' : row.expiresAt,
        ]);
        const previous = combined.get(key);
        combined.set(key, previous ? { ...previous, amount: previous.amount + row.amount } : row);
    }
    return [...combined.values()];
}

type ResolvedStockAmount = VariantAmount & { variantId: string };

async function resolveStockAmounts(
    groupId: string,
    rows: readonly VariantAmount[],
    session: ClientSession
): Promise<ResolvedStockAmount[] | undefined> {
    const names = [...new Set(rows.flatMap(({ variant, variantId }) => (variantId ? [] : [variant])))];
    const labelsByName = names.length ? await findVariantIds(groupId, names, session, true) : new Map<string, string>();
    const ids = [...new Set(rows.flatMap(({ variantId }) => (variantId ? [variantId] : [])))];
    const variantsById = new Map<string, string>();
    if (ids.length) {
        const variants = await (
            await db()
        )
            .collection<{ variant: string; groupId: string }>('variants')
            .find({ groupId, _id: { $in: ids.map((id) => new ObjectId(id)) } }, { projection: { variant: 1 }, session })
            .toArray();
        for (const { _id, variant } of variants) {
            variantsById.set(String(_id), variant);
        }
    }

    const resolved: ResolvedStockAmount[] = [];
    for (const row of rows) {
        const id = row.variantId ?? labelsByName.get(row.variant);
        const name = row.variantId ? variantsById.get(row.variantId) : row.variant;
        if (!id || !name) {
            return undefined;
        }
        resolved.push({ ...row, variant: name, variantId: id });
    }
    return resolved;
}

async function activeGroupName(id: string, session: ClientSession): Promise<string | undefined> {
    const group = await (
        await db()
    )
        .collection<{ group: string; archivedAt?: number }>('groups')
        .findOne({ _id: new ObjectId(id), archivedAt: { $exists: false } }, { projection: { group: 1 }, session });
    return group?.group;
}

export async function setAmounts(
    { group, name, productId, year, amounts: requested, comment }: SetAmounts,
    user: string | undefined,
    session: ClientSession,
    mergePrevious = false,
    edit?: { applied: (amounts: readonly VariantAmount[]) => void }
): Promise<boolean> {
    if (!group || !name || !requested?.length) {
        return false;
    }
    const source = productId
        ? { _id: new ObjectId(productId) }
        : { groupId: (await findGroupId(group, session, !edit)) ?? '', name };
    const filter = { ...source, ...((edit || productId) && { archivedAt: { $exists: false } }) };
    const operations: AnyBulkWriteOperation<StoredProduct>[] = [];
    const col = await storedProducts();
    const product = await col.findOne(filter, {
        projection: { groupId: 1, years: 1, missing: 1, updates: 1 },
        session,
    });
    if (!product || (productId && !(await activeGroupName(product.groupId, session)))) {
        if (edit) {
            throw new CatalogConflict();
        }
        return false;
    }
    const resolved = await resolveStockAmounts(product.groupId, requested, session);
    if (!resolved) {
        if (edit) {
            throw new CatalogConflict();
        }
        return false;
    }
    if (edit) {
        const additions = [...new Set(resolved.filter(hasAmount).map(({ variant }) => variant))];
        if (additions.length && (await findVariantIds(product.groupId, additions, session)).size !== additions.length) {
            throw new CatalogConflict();
        }
    }
    const changes = resolved.map(({ variantId: id, ...row }) => ({ ...row, variant: id }));
    const currentYears = product.years?.map(fromStoredYear);
    const amounts = year
        ? combineStockRows(currentYears?.find((y) => y.year === year)?.amounts ?? [])
        : (getCombinedAmounts(currentYears) ?? []);

    // Additions in the same edit are available to all its removals. Competing removals
    // use the remaining balance in request order so each history line records what it took.
    let balances = changes.filter(hasAmount).reduce(addVariantAmount, amounts);
    const historyAmounts: VariantAmount[] = [];
    const pantryConsumed = new Set<string>();
    for (const change of changes) {
        const { variant, suspicious, home, expiresAt } = change;
        const amount =
            change.amount < 0
                ? -Math.min(
                      -change.amount,
                      Math.max(0, getVariantAmount(balances, variant, suspicious, home, expiresAt))
                  )
                : change.amount;
        if (edit && amount !== change.amount) {
            throw new CatalogConflict();
        }
        if (!amount) {
            continue;
        }
        const applied = cleanupRecycled({ ...change, amount });
        historyAmounts.push(applied);
        if (amount < 0) {
            balances = addVariantAmount(balances, applied);
            if (!home && change.recycled === false) {
                pantryConsumed.add(variant);
            }
        }
    }
    for (const variant of pantryConsumed) {
        const homeBalance = Math.min(
            getVariantAmount(amounts, variant, false, true),
            getVariantAmount(balances, variant, false, true)
        );
        if (homeBalance > 0) {
            const applied = { variant, amount: -homeBalance, recycled: false, home: true };
            historyAmounts.push(applied);
            balances = addVariantAmount(balances, applied);
        }
    }
    const updates = balances.filter(hasAmount).map(cleanupRecycled);
    if (!historyAmounts.length || (!amounts.length && !updates.length)) {
        return false;
    }
    if (edit) {
        const namesById = new Map(resolved.map(({ variantId: id, variant }) => [id, variant]));
        edit.applied(historyAmounts.map((row) => ({ ...row, variant: namesById.get(row.variant)! })));
    }

    const newEntry = {
        time: Date.now(),
        user,
        ...(comment ? { comment } : {}),
        years: [{ year, amounts: historyAmounts.map(toStoredAmount) }],
    };
    const previousUpdates = product?.updates ?? [];
    const previousEntry = previousUpdates.at(-1);
    const newUpdates =
        mergePrevious && previousEntry
            ? [
                  ...previousUpdates.slice(0, -1),
                  { ...previousEntry, years: [...previousEntry.years, ...newEntry.years] },
              ]
            : [...previousUpdates, newEntry];
    // clear undates on new update
    operations.push({ updateOne: { filter, update: { $set: { updates: newUpdates }, $unset: { undates: 1 } } } });

    // Drop empty stock years while keeping the applied changes in history.
    if (!updates.length) {
        operations.push({
            updateOne: {
                filter,
                update: year ? { $pull: { years: { year } } } : { $unset: { years: 1, missing: 1 } },
            },
        });
    } else if (!amounts.length) {
        operations.push({
            updateOne: { filter, update: { $push: { years: { year, amounts: updates.map(toStoredAmount) } } } },
        });
    } else {
        operations.push({
            updateOne: year
                ? {
                      filter,
                      update: { $set: { 'years.$[y].amounts': updates.map(toStoredAmount) } },
                      arrayFilters: [{ 'y.year': year }],
                  }
                : {
                      filter,
                      update: { $set: { years: [{ year, amounts: updates.map(toStoredAmount) }] } },
                  },
        });
    }

    // remove missing flag if amount decreased but not recycled
    if (product?.missing && historyAmounts.some((a) => !a.recycled && a.amount < 0)) {
        operations.push({ updateOne: { filter, update: { $unset: { missing: 1 } } } });
    }

    // clear all other empty years
    operations.push({
        updateOne: {
            filter: { ...filter, years: { $size: 0 } },
            update: { $unset: { years: 1, missing: 1 } },
        },
    });

    return await col.bulkWrite(operations, { session }).then(hasEffect);
}

/** Moves stock rows between products, preserving their flags and creating missing target-group variants. */
export async function transferAmounts(
    { group, name, productId, year, targetGroup, targetName, targetProductId, amounts, comment }: TransferAmounts,
    user: string | undefined,
    session: ClientSession
): Promise<boolean> {
    if (
        !group ||
        !name ||
        !targetGroup ||
        !targetName ||
        (!productId && !targetProductId && group === targetGroup && name === targetName) ||
        !amounts.length
    ) {
        return false;
    }
    if (amounts.some((amount) => !amount.variant || !(amount.amount > 0))) {
        return false;
    }
    const guarded = !!(productId || targetProductId);
    const unavailable = () => {
        if (guarded) {
            throw new CatalogConflict();
        }
        return false;
    };
    const col = await storedProducts();
    const source = await col.findOne(
        { ...(await productRequestFilter({ group, name, productId }, session)), archivedAt: { $exists: false } },
        { projection: { years: 1, groupId: 1 }, session }
    );
    const target = await col.findOne(
        {
            ...(await productRequestFilter(
                { group: targetGroup, name: targetName, productId: targetProductId },
                session
            )),
            archivedAt: { $exists: false },
        },
        { projection: { groupId: 1 }, session }
    );
    if (!source || !target) {
        return unavailable();
    }
    if (String(source._id) === String(target._id)) {
        return false;
    }
    const sourceGroup = guarded ? await activeGroupName(source.groupId, session) : group;
    const destinationGroup = guarded ? await activeGroupName(target.groupId, session) : targetGroup;
    if (!sourceGroup || !destinationGroup) {
        return unavailable();
    }
    const resolved = await resolveStockAmounts(source.groupId, amounts, session);
    if (!resolved) {
        return unavailable();
    }
    // Merge duplicate selections before validation, including rows that refer to the same ID with different labels.
    const requested = resolved
        .map(({ variantId, ...row }) => ({ ...row, variant: variantId }))
        .reduce(addVariantAmount, [] as readonly VariantAmount[]);
    const sourceYears = source.years?.map(fromStoredYear);
    const sourceAmounts =
        (year ? sourceYears?.find((entry) => entry.year === year)?.amounts : getCombinedAmounts(sourceYears)) ?? [];
    if (
        requested.some(
            (amount) =>
                getVariantAmount(sourceAmounts, amount.variant, !!amount.suspicious, !!amount.home, amount.expiresAt) <
                amount.amount
        )
    ) {
        return unavailable();
    }

    const namesById = new Map(resolved.map(({ variantId, variant }) => [variantId, variant]));
    const labeled = requested.map((row) => ({ ...row, variant: namesById.get(row.variant)!, variantId: row.variant }));
    const crossGroup = source.groupId !== target.groupId;
    if (crossGroup) {
        const variants = [...new Set(labeled.map(({ variant }) => variant))];
        if (guarded) {
            await copyVariants(sourceGroup, destinationGroup, variants, session, {
                groupId: source.groupId,
                targetGroupId: target.groupId,
            });
        } else {
            await copyVariants(sourceGroup, destinationGroup, variants, session);
        }
    }

    const removed = labeled.map((amount) => ({ ...amount, amount: -amount.amount }));
    const added = crossGroup ? labeled.map(({ variantId: _sourceVariantId, ...row }) => row) : labeled;
    // MongoDB sessions do not support concurrent operations. Both writes remain atomic because
    // the surrounding transaction commits only after the second one succeeds.
    const edit = guarded ? { applied: () => undefined } : undefined;
    const sourceChanged = await setAmounts(
        { group: sourceGroup, name, productId, year, amounts: removed, comment },
        user,
        session,
        false,
        edit
    );
    const targetChanged = await setAmounts(
        { group: destinationGroup, name: targetName, productId: targetProductId, year, amounts: added, comment },
        user,
        session,
        false,
        edit
    );
    await assertSuccess(sourceChanged && targetChanged);
    return true;
}

export async function moveConsumedToRecycled(
    { group, name, productId, year, variant, variantId, amount, flags = {}, sourceSessionId }: MoveConsumedToRecycled,
    user: string | undefined,
    session: ClientSession
): Promise<boolean> {
    if (!group || !name || !variant || !(amount > 0)) {
        return false;
    }

    const col = await storedProducts();
    const source = (await getProductUpdates({ group, name, productId, year }, session)).find(
        (entry) => entry.sessionId === sourceSessionId
    );
    const available = source?.amounts?.find(
        (line) =>
            (variantId ? line.variantId === variantId : line.variant === variant) &&
            line.recycled === false &&
            !!line.home === !!flags.home &&
            !!line.suspicious === !!flags.suspicious &&
            line.expiresAt === flags.expiresAt
    );
    if (!source || !available || available.amount > -amount) {
        return false;
    }
    const filter = await productRequestFilter({ group, name, productId }, session);
    const id =
        available.variantId ??
        (await findVariantIds((await productFilter(group, name, session)).groupId, [variant], session, true)).get(
            variant
        );
    if (!id) {
        return false;
    }
    // Leaves old history untouched and records the correction as its own update entry (net
    // effect on current stock is zero) so it plays nicely with undo/redo like any other update.
    const newEntry: Update = {
        time: Date.now(),
        user,
        recycleSource: { time: source.time, ...(source.user ? { user: source.user } : {}) },
        years: [
            {
                year,
                amounts: [
                    cleanupRecycled({ variant: id, amount, recycled: false, ...flags }),
                    cleanupRecycled({ variant: id, amount: -amount, recycled: true, ...flags }),
                ],
            },
        ],
    };

    return col
        .updateOne(filter, { $push: { updates: toStoredHistory(newEntry) }, $unset: { undates: 1 } }, { session })
        .then(hasEffect);
}

function invertAmounts(amounts: readonly VariantAmount[]): VariantAmount[] {
    return amounts.map((a) => ({ ...a, amount: -a.amount }));
}

export async function undoProduct(
    { group, name, productId, year }: ProductYearIdentity,
    session: ClientSession
): Promise<boolean> {
    if (!group || !name) {
        return false;
    }

    const filter = await productRequestFilter({ group, name, productId }, session);
    const col = await storedProducts();
    const product = await col.findOne(filter, {
        projection: { years: 1, updates: 1, undates: 1 },
        session,
    });

    const updates = product?.updates ?? [];
    const entryIndex = [...updates].reverse().findIndex((u) => u.years.some((y) => y.year === year));
    if (entryIndex === -1) {
        return false;
    }
    const realIndex = updates.length - 1 - entryIndex;
    const entry = updates[realIndex];
    const newUpdates = [...updates.slice(0, realIndex), ...updates.slice(realIndex + 1)];
    const newUndates = [...(product?.undates ?? []), entry];

    const operations: AnyBulkWriteOperation<StoredProduct>[] = [
        { updateOne: { filter, update: { $set: { updates: newUpdates, undates: newUndates } } } },
    ];

    const currentYears = product?.years?.map(fromStoredYear);
    // apply inverted amounts to years
    for (const { year: entryYear, amounts: entryAmounts } of entry.years) {
        const inverted = invertAmounts(entryAmounts.map(fromStoredAmount));
        const currentAmounts =
            (entryYear ? currentYears?.find((y) => y.year === entryYear)?.amounts : getCombinedAmounts(currentYears)) ??
            [];
        const newAmounts = inverted.reduce(addVariantAmount, currentAmounts).filter(hasAmount).map(cleanupRecycled);

        if (!newAmounts.length) {
            operations.push({
                updateOne: {
                    filter,
                    update: entryYear ? { $pull: { years: { year: entryYear } } } : { $unset: { years: 1 } },
                },
            });
        } else if (!currentAmounts.length) {
            operations.push({
                updateOne: {
                    filter,
                    update: { $push: { years: { year: entryYear, amounts: newAmounts.map(toStoredAmount) } } },
                },
            });
        } else {
            operations.push({
                updateOne: entryYear
                    ? {
                          filter,
                          update: { $set: { 'years.$[y].amounts': newAmounts.map(toStoredAmount) } },
                          arrayFilters: [{ 'y.year': entryYear }],
                      }
                    : {
                          filter,
                          update: { $set: { years: [{ year: entryYear, amounts: newAmounts.map(toStoredAmount) }] } },
                      },
            });
        }
    }

    operations.push({
        updateOne: {
            filter: { ...filter, years: { $size: 0 } },
            update: { $unset: { years: 1, missing: 1 } },
        },
    });

    return await col.bulkWrite(operations, { session }).then(hasEffect);
}

export async function redoProduct(
    { group, name, productId, year }: ProductYearIdentity,
    session: ClientSession
): Promise<boolean> {
    if (!group || !name) {
        return false;
    }

    const filter = await productRequestFilter({ group, name, productId }, session);
    const col = await storedProducts();
    const product = await col.findOne(filter, {
        projection: { years: 1, updates: 1, undates: 1 },
        session,
    });

    const undates = product?.undates ?? [];
    const entryIndex = [...undates].reverse().findIndex((u) => u.years.some((y) => y.year === year));
    if (entryIndex === -1) {
        return false;
    }
    const realIndex = undates.length - 1 - entryIndex;
    const entry = undates[realIndex];
    const newUndates = [...undates.slice(0, realIndex), ...undates.slice(realIndex + 1)];
    const newUpdates = [...(product?.updates ?? []), entry];

    const operations: AnyBulkWriteOperation<StoredProduct>[] = [
        {
            updateOne: {
                filter,
                update: newUndates.length
                    ? { $set: { updates: newUpdates, undates: newUndates } }
                    : { $set: { updates: newUpdates }, $unset: { undates: 1 } },
            },
        },
    ];

    const currentYears = product?.years?.map(fromStoredYear);
    // re-apply original amounts to years
    for (const { year: entryYear, amounts: entryAmounts } of entry.years) {
        const currentAmounts =
            (entryYear ? currentYears?.find((y) => y.year === entryYear)?.amounts : getCombinedAmounts(currentYears)) ??
            [];
        const newAmounts = entryAmounts
            .map(fromStoredAmount)
            .reduce(addVariantAmount, currentAmounts)
            .filter(hasAmount)
            .map(cleanupRecycled);

        if (!newAmounts.length) {
            operations.push({
                updateOne: {
                    filter,
                    update: entryYear ? { $pull: { years: { year: entryYear } } } : { $unset: { years: 1 } },
                },
            });
        } else if (!currentAmounts.length) {
            operations.push({
                updateOne: {
                    filter,
                    update: { $push: { years: { year: entryYear, amounts: newAmounts.map(toStoredAmount) } } },
                },
            });
        } else {
            operations.push({
                updateOne: entryYear
                    ? {
                          filter,
                          update: { $set: { 'years.$[y].amounts': newAmounts.map(toStoredAmount) } },
                          arrayFilters: [{ 'y.year': entryYear }],
                      }
                    : {
                          filter,
                          update: { $set: { years: [{ year: entryYear, amounts: newAmounts.map(toStoredAmount) }] } },
                      },
            });
        }
    }

    operations.push({
        updateOne: {
            filter: { ...filter, years: { $size: 0 } },
            update: { $unset: { years: 1, missing: 1 } },
        },
    });

    return await col.bulkWrite(operations, { session }).then(hasEffect);
}

export async function setRemoving(
    { group, name, productId, year, removing }: SetProductRemoving,
    session: ClientSession
): Promise<boolean> {
    if (!group || !name || !year) {
        return false;
    }
    return (await storedProducts())
        .updateOne(
            {
                ...(await productRequestFilter({ group, name, productId }, session)),
                'years.year': year,
            } as Filter<StoredProduct>,
            { [removing ? '$set' : '$unset']: { 'years.$.removing': removing } },
            { session }
        )
        .then(hasEffect);
}

export async function setMissing(
    { group, name, productId, missing }: SetProductMissing,
    session: ClientSession
): Promise<boolean> {
    if (!group || !name) {
        return false;
    }
    return (await storedProducts())
        .updateOne(
            await productRequestFilter({ group, name, productId }, session),
            { [missing ? '$set' : '$unset']: { missing } },
            { session }
        )
        .then(hasEffect);
}

export async function setMissingBulk({ updates }: ApplyReview, session: ClientSession): Promise<boolean> {
    if (!updates?.length) {
        return false;
    }
    const operations: AnyBulkWriteOperation<StoredProduct>[] = [];
    let identifiedUpdates = 0;
    for (const update of updates) {
        const { productId, missing } = update;
        if (productId) {
            identifiedUpdates++;
        }
        const filter = productId
            ? { _id: new ObjectId(productId) }
            : 'group' in update
              ? await productFilter(update.group, update.name, session)
              : { groupId: '' };
        operations.push({
            updateOne: {
                filter: { ...filter, archivedAt: { $exists: false } },
                update: missing ? { $set: { missing: true } } : { $unset: { missing: 1 } },
            },
        });
    }
    const result = await (await storedProducts()).bulkWrite(operations, { session });
    if (identifiedUpdates && result.matchedCount !== updates.length) {
        throw new CatalogConflict();
    }
    return identifiedUpdates > 0 || hasEffect(result);
}

async function getProductHistory(
    { group, name, productId, year }: ProductYearIdentity,
    field: 'updates' | 'undates',
    session: ClientSession
): Promise<History[]> {
    return (await storedProducts())
        .aggregate<WithId<History>>(
            [
                { $match: await productRequestFilter({ group, name, productId }, session) },
                ...productDisplayStages(!!productId),
                ...buildHistoryPipeline(
                    group,
                    name,
                    field,
                    { [`${field}.years`]: { $elemMatch: { year } } },
                    undefined,
                    { $eq: ['$$y.year', year] },
                    field === 'updates',
                    !productId
                ),
            ],
            { session }
        )
        .toArray();
}

export async function getProductUpdates(identity: ProductYearIdentity, session: ClientSession): Promise<History[]> {
    return getProductHistory(identity, 'updates', session);
}

export async function getProductUndates(identity: ProductYearIdentity, session: ClientSession): Promise<History[]> {
    return getProductHistory(identity, 'undates', session);
}
