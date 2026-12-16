import { ObjectId, type ClientSession } from 'mongodb';

import {
    SchemaError,
    type AddProduct,
    type DeleteProduct,
    type MoveProduct,
    type RenameProduct,
    type SetProductExpiryTolerance,
    type SetProductParent,
} from '~/schema';
import { CatalogConflict } from '~/server/data/catalogConflict';
import { findGroupId, findVariantIds, findVariantNames, lockCatalogReferences } from '~/server/data/catalogReferences';
import {
    productRequestFilter,
    storedProducts,
    type StoredProduct,
    type StoredYear,
} from '~/server/data/productStorage';
import { handleDuplicate, hasEffect } from '~/server/data/utils';
import { copyVariants } from '~/server/data/variants';

const rejectDuplicateProduct = (cause: unknown): never =>
    handleDuplicate(cause, () => {
        throw new Error(SchemaError.NameAlreadyExists);
    });

export async function addProduct(
    { group, groupId: requestedGroupId, name, parent, parentId: requestedParentId }: AddProduct,
    session: ClientSession,
    created?: (id: string) => void
): Promise<boolean> {
    if (!group || !name || (!requestedParentId && parent === name)) {
        return false;
    }
    await lockCatalogReferences(session);
    const groupId = await findGroupId(group, session, false, requestedGroupId);
    if (!groupId) {
        return false;
    }
    const col = await storedProducts();
    const parentDocument =
        parent || requestedParentId
            ? await col.findOne(
                  {
                      groupId,
                      ...(requestedParentId ? { _id: new ObjectId(requestedParentId) } : { name: parent }),
                      archivedAt: { $exists: false },
                  },
                  { session }
              )
            : undefined;
    if ((parent || requestedParentId) && (!parentDocument || parentDocument.name === name)) {
        return false;
    }
    const parentId = parentDocument?._id.toString();
    const identity = { groupId, name };
    const archived = await col.findOne({ ...identity, archivedAt: { $exists: true } }, { session });
    if (archived) {
        created?.(archived._id.toString());
        return col
            .updateOne(
                { _id: archived._id },
                { $unset: { archivedAt: 1 }, ...(parentId ? { $set: { parentId } } : {}) },
                { session }
            )
            .then(hasEffect);
    }
    return col
        .insertOne({ ...identity, ...(parentId ? { parentId } : {}) }, { session })
        .then((result) => {
            created?.(result.insertedId.toString());
            return hasEffect(result);
        })
        .catch(rejectDuplicateProduct);
}

export async function renameProduct(
    { group, name, productId, targetName }: RenameProduct,
    session: ClientSession
): Promise<boolean> {
    if (!group || !name || !targetName || (!productId && name === targetName)) {
        return false;
    }
    return (await storedProducts())
        .updateOne(
            { ...(await productRequestFilter({ group, name, productId }, session)), archivedAt: { $exists: false } },
            { $set: { name: targetName } },
            { session }
        )
        .then(hasEffect)
        .catch(rejectDuplicateProduct);
}

function getDescendantIds(id: string, childrenByParent: ReadonlyMap<string, readonly string[]>): Set<string> {
    const descendants = new Set<string>();
    const stack = [id];
    while (stack.length) {
        for (const child of childrenByParent.get(stack.pop()!) ?? []) {
            if (!descendants.has(child)) {
                descendants.add(child);
                stack.push(child);
            }
        }
    }
    return descendants;
}

export async function setProductParent(
    { group, name, productId, parent, parentId: requestedParentId }: SetProductParent,
    session: ClientSession
): Promise<boolean> {
    if (!group || !name || (!requestedParentId && parent === name)) {
        return false;
    }

    await lockCatalogReferences(session);
    const col = await storedProducts();
    const filter = {
        ...(await productRequestFilter({ group, name, productId }, session)),
        archivedAt: { $exists: false },
    };
    if (!parent && !requestedParentId) {
        return col.updateOne(filter, { $unset: { parentId: 1 } }, { session }).then(hasEffect);
    }

    const current = await col.findOne(filter, { projection: { groupId: 1 }, session });
    if (!current) {
        return false;
    }
    const siblings = await col
        .find(
            { groupId: current.groupId, archivedAt: { $exists: false } },
            { projection: { name: 1, parentId: 1 }, session }
        )
        .toArray();
    const currentId = current._id.toString();
    const parentId = siblings
        .find((p) => (requestedParentId ? p._id.toString() === requestedParentId : p.name === parent))
        ?._id.toString();
    if (!parentId || parentId === currentId) {
        return false;
    }

    const childrenByParent = new Map<string, string[]>();
    for (const p of siblings) {
        if (p.parentId) {
            childrenByParent.set(p.parentId, [...(childrenByParent.get(p.parentId) ?? []), p._id.toString()]);
        }
    }
    if (getDescendantIds(currentId, childrenByParent).has(parentId)) {
        return false;
    }

    return col.updateOne(filter, { $set: { parentId } }, { session }).then(hasEffect);
}

export async function setProductExpiryTolerance(
    { group, name, productId, days: expiryToleranceDays }: SetProductExpiryTolerance,
    session: ClientSession
): Promise<boolean> {
    if (!group || !name || !Number.isInteger(expiryToleranceDays) || expiryToleranceDays < 0) {
        return false;
    }
    const col = await storedProducts();
    const filter = {
        ...(await productRequestFilter({ group, name, productId }, session)),
        ...(productId && { archivedAt: { $exists: false } }),
    };
    return expiryToleranceDays
        ? col.updateOne(filter, { $set: { expiryToleranceDays } }, { session }).then(hasEffect)
        : col.updateOne(filter, { $unset: { expiryToleranceDays: 1 } }, { session }).then(hasEffect);
}

function collectVariantIds(product: StoredProduct): string[] {
    const ids = new Set([
        ...Object.keys(product.variantImages ?? {}),
        ...Object.keys(product.variantPhotos ?? {}),
        ...Object.keys(product.variantImagesChecked ?? {}),
    ]);
    for (const year of [
        ...(product.years ?? []),
        ...(product.updates ?? []).flatMap((update) => update.years),
        ...(product.undates ?? []).flatMap((update) => update.years),
    ]) {
        for (const { variantId } of year.amounts ?? []) {
            ids.add(variantId);
        }
    }
    return [...ids];
}

export async function moveProduct(
    { group, name, productId, targetGroup, targetGroupId, targetName }: MoveProduct,
    session: ClientSession
): Promise<boolean> {
    if (!group || !name || !targetGroup || (!productId && group === targetGroup)) {
        return false;
    }
    await lockCatalogReferences(session);
    const col = await storedProducts();
    const groupId = await findGroupId(targetGroup, session, false, targetGroupId);
    const current = await col.findOne(
        { ...(await productRequestFilter({ group, name, productId }, session)), archivedAt: { $exists: false } },
        { session }
    );
    if (!groupId || !current || current.groupId === groupId) {
        return false;
    }
    if (await col.countDocuments({ parentId: current._id.toString() }, { session })) {
        throw new Error(SchemaError.CannotMoveProductWithChildren);
    }
    const ids = collectVariantIds(current);
    const names = await findVariantNames(ids, session);
    const variants = [...new Set(names.values())];
    if (variants.length) {
        await copyVariants(group, targetGroup, variants, session, { groupId: current.groupId, targetGroupId: groupId });
    }
    const targetIds = await findVariantIds(groupId, variants, session, true);
    function remap(id: string) {
        const target = targetIds.get(names.get(id) ?? '');
        if (!target) {
            throw new CatalogConflict();
        }
        return target;
    }
    const remapYears = <T extends StoredYear>(years: readonly T[]): T[] =>
        years.map((year) => ({
            ...year,
            amounts: year.amounts.map((row) => ({ ...row, variantId: remap(row.variantId) })),
        }));
    const remapHistory = <T extends { years: NonNullable<StoredProduct['updates']>[number]['years'] }>(
        history: readonly T[]
    ): T[] => history.map((entry) => ({ ...entry, years: remapYears(entry.years) }));
    const remapMap = <T>(images: Readonly<Record<string, T>>): Record<string, T> =>
        Object.fromEntries(Object.entries(images).map(([id, value]) => [remap(id), value]));
    const { years, updates, undates, variantImages, variantPhotos, variantImagesChecked } = current;
    const $set = {
        groupId,
        name: targetName || current.name,
        ...(years && { years: remapYears(years) }),
        ...(updates && { updates: remapHistory(updates) }),
        ...(undates && { undates: remapHistory(undates) }),
        ...(variantImages && { variantImages: remapMap(variantImages) }),
        ...(variantPhotos && { variantPhotos: remapMap(variantPhotos) }),
        ...(variantImagesChecked && { variantImagesChecked: remapMap(variantImagesChecked) }),
    };
    return col
        .updateOne({ _id: current._id }, { $set, $unset: { parentId: 1 } }, { session, ignoreUndefined: true })
        .then(hasEffect)
        .catch(rejectDuplicateProduct);
}

export async function deleteProduct(
    { group, name, productId }: DeleteProduct,
    session: ClientSession
): Promise<boolean> {
    if (!group || !name) {
        return false;
    }
    await lockCatalogReferences(session);
    const col = await storedProducts();
    const product = await col.findOne(
        { ...(await productRequestFilter({ group, name, productId }, session)), archivedAt: { $exists: false } },
        { session }
    );
    if (
        !product ||
        (await col.countDocuments({ parentId: product._id.toString(), archivedAt: { $exists: false } }, { session }))
    ) {
        return false;
    }
    return col.updateOne({ _id: product._id }, { $set: { archivedAt: Date.now() } }, { session }).then(hasEffect);
}

export async function deleteProductsVariant(
    _group: string,
    _variant: string,
    _session: ClientSession
): Promise<boolean> {
    // Kept only as a compatibility boundary for old callers. Variant history is embedded in
    // products, so there is intentionally nothing to erase here.
    return false;
}

export async function deleteProductsGroup(_group: string, _session: ClientSession): Promise<boolean> {
    // Category archiving is inherited by products; do not mark each child or erase its history.
    return false;
}
