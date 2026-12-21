'use server';

import equal from 'fast-deep-equal';
import { MongoError, ObjectId } from 'mongodb';

import type { CatalogConflictResult } from '~/common/catalog';
import type { Product } from '~/schema';
import { productEditRequestSchema, productEditSnapshot, type ProductEditRequest } from '~/schema/productEdit';
import { requireSession } from '~/server/auth/session';
import { withinCatalogMutation } from '~/server/data/catalogChanges';
import { CatalogConflict, reportCatalogConflict } from '~/server/data/catalogConflict';
import { requireActiveGroupForWrite } from '~/server/data/catalogReferences';
import { moveProductOccurrences } from '~/server/data/common';
import { classifyImage, deleteImages, saveImage } from '~/server/data/images';
import { renameProduct, setProductExpiryTolerance, setProductParent } from '~/server/data/products';
import { productRequestFilter, storedProducts } from '~/server/data/productStorage';
import { imageFieldUpdate } from '~/server/data/resolveImage';
import { withStagedImage, type ImageActionResult } from '~/server/data/stagedImages';
import { assertSuccess } from '~/server/data/utils';

type ProductImages = Pick<Product, 'image' | 'photo'>;

export async function editProductAction(
    request: ProductEditRequest
): Promise<ImageActionResult | CatalogConflictResult> {
    const profile = await requireSession();
    const { source, expected, target } = productEditRequestSchema.parse(request);
    return reportCatalogConflict(true, () =>
        withStagedImage(target, profile.email ?? '', async (resolved) => {
            let previousImages: ProductImages | undefined;
            let replacement: ProductImages | undefined;
            try {
                await withinCatalogMutation(
                    profile,
                    { kind: 'product-updated', name: target.name },
                    async (session) => {
                        const sourceGroupId = await requireActiveGroupForWrite(source.group, session, source.groupId);
                        const targetGroupId = await requireActiveGroupForWrite(target.group, session, target.groupId);
                        const moved = sourceGroupId !== targetGroupId;

                        const products = await storedProducts();
                        const current = await products.findOne(
                            {
                                ...(await productRequestFilter(source, session)),
                                archivedAt: { $exists: false },
                            },
                            {
                                projection: {
                                    groupId: 1,
                                    name: 1,
                                    parentId: 1,
                                    expiryToleranceDays: 1,
                                    image: 1,
                                    photo: 1,
                                },
                                session,
                            }
                        );
                        const parent =
                            current?.parentId && expected.parentId === undefined
                                ? await products.findOne(
                                      { _id: new ObjectId(current.parentId) },
                                      { projection: { name: 1 }, session }
                                  )
                                : undefined;
                        if (
                            !current ||
                            current.groupId !== sourceGroupId ||
                            current.name !== source.name ||
                            !equal(
                                productEditSnapshot({
                                    ...current,
                                    id: expected.parentId !== undefined ? current._id.toString() : undefined,
                                    parent: parent?.name,
                                }),
                                expected
                            )
                        ) {
                            throw new CatalogConflict();
                        }

                        const renamed = current.name !== target.name;
                        const requestIdentity = {
                            ...(source.productId && { productId: source.productId }),
                            group: source.group,
                            name: source.name,
                        };
                        if (moved) {
                            await assertSuccess(
                                await moveProductOccurrences(
                                    {
                                        ...requestIdentity,
                                        targetGroup: target.group,
                                        targetGroupId,
                                        targetName: target.name,
                                    },
                                    session
                                )
                            );
                        } else if (renamed) {
                            await assertSuccess(
                                await renameProduct({ ...requestIdentity, targetName: target.name }, session)
                            );
                        }

                        const identity = { ...requestIdentity, group: target.group, name: target.name };
                        const changedParent =
                            target.parentId !== undefined
                                ? target.parentId !== (moved ? null : expected.parentId)
                                : target.parent !== (moved ? '' : expected.parent);
                        const changedExpiry = target.expiryToleranceDays !== expected.expiryToleranceDays;
                        const changedImage = resolved.image !== undefined && resolved.image !== expected.image;
                        if (changedParent) {
                            const changed = await setProductParent(
                                {
                                    ...identity,
                                    parent: target.parentId === undefined ? target.parent || undefined : undefined,
                                    ...(target.parentId && { parentId: target.parentId }),
                                },
                                session
                            );
                            if (!changed && target.parentId) {
                                throw new CatalogConflict();
                            }
                            await assertSuccess(changed);
                        }
                        if (changedExpiry) {
                            await assertSuccess(
                                await setProductExpiryTolerance(
                                    { ...identity, days: target.expiryToleranceDays },
                                    session
                                )
                            );
                        }
                        if (changedImage) {
                            previousImages = { image: current.image, photo: current.photo };
                            replacement = {};
                            if (resolved.image?.startsWith('data:')) {
                                const savedImage = await saveImage(resolved.image);
                                replacement = { image: savedImage };
                                replacement = await classifyImage(savedImage);
                            }
                            const { $set, $unset } = imageFieldUpdate(replacement, 'image', 'photo');
                            await products.updateOne({ _id: current._id }, { $set, $unset }, { session });
                        }
                        return moved || renamed || changedParent || changedExpiry || changedImage;
                    }
                );
            } catch (error) {
                if (
                    replacement &&
                    !(error instanceof MongoError && error.hasErrorLabel('UnknownTransactionCommitResult'))
                ) {
                    await deleteImages(replacement.image, replacement.photo);
                }
                throw error;
            }
            if (previousImages) {
                await deleteImages(previousImages.image, previousImages.photo);
            }
        })
    );
}
