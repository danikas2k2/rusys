import { ObjectId, type ClientSession } from 'mongodb';

import type { SetProductImage, SetVariantImage } from '~/schema';
import { findVariantIds } from '~/server/data/catalogReferences';
import { productRequestFilter, storedProducts } from '~/server/data/productStorage';
import { imageFieldUpdate, resolveImage, type DeferImageDeletion } from '~/server/data/resolveImage';
import { hasEffect } from '~/server/data/utils';
import { db } from '~/server/db';

export async function setImage(
    { group, name, productId, image }: SetProductImage,
    session: ClientSession,
    defer?: DeferImageDeletion
): Promise<boolean> {
    if (!group || !name) {
        return false;
    }
    const col = await storedProducts();
    const filter = await productRequestFilter({ group, name, productId }, session);
    const existing = await col.findOne(
        { ...filter, ...(productId && { archivedAt: { $exists: false } }) },
        { session }
    );
    if (!existing) {
        return false;
    }
    const resolved = await resolveImage(image, existing.image, existing.photo, defer);
    const { $set, $unset } = imageFieldUpdate(resolved, 'image', 'photo');
    return col
        .updateOne(
            { _id: existing._id },
            { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) },
            { session }
        )
        .then(hasEffect);
}

export async function setVariantImage(
    { group, name, productId, variant, variantId, image }: SetVariantImage,
    session: ClientSession,
    defer?: DeferImageDeletion
): Promise<boolean> {
    if (!group || !name || !variant) {
        return false;
    }
    const col = await storedProducts();
    const filter = await productRequestFilter({ group, name, productId }, session);
    const existing = await col.findOne(
        { ...filter, ...(productId && { archivedAt: { $exists: false } }) },
        { session }
    );
    if (!existing) {
        return false;
    }
    if (variantId) {
        const variants = (await db()).collection('variants');
        const record = await variants.findOne(
            { _id: new ObjectId(variantId), groupId: existing.groupId },
            { projection: { _id: 1 }, session }
        );
        if (!record) {
            return false;
        }
    }
    const storedVariantId =
        variantId ?? (await findVariantIds(existing.groupId, [variant], session, true)).get(variant);
    if (!storedVariantId) {
        return false;
    }
    const resolved = await resolveImage(
        image,
        existing.variantImages?.[storedVariantId],
        existing.variantPhotos?.[storedVariantId],
        defer
    );
    const { $set, $unset } = imageFieldUpdate(
        resolved,
        `variantImages.${storedVariantId}`,
        `variantPhotos.${storedVariantId}`
    );
    return col
        .updateOne(
            { _id: existing._id },
            { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) },
            { session }
        )
        .then(hasEffect);
}
