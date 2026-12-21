'use server';

import type { CatalogConflictResult } from '~/common/catalog';
import type { CatalogChangeDetail } from '~/common/catalogChanges';
import {
    addProductSchema,
    applyReviewSchema,
    deleteProductSchema,
    moveConsumedToRecycledSchema,
    moveProductSchema,
    productYearIdentitySchema,
    renameProductSchema,
    SchemaError,
    setAmountsSchema,
    setProductExpiryToleranceSchema,
    setProductImageSchema,
    setProductMissingSchema,
    setProductParentSchema,
    setProductRemovingSchema,
    setVariantImageSchema,
    transferAmountsSchema,
    type AddProduct,
    type ApplyReview,
    type DeleteProduct,
    type MoveConsumedToRecycled,
    type MoveProduct,
    type ProductHistory,
    type ProductYearIdentity,
    type RenameProduct,
    type SetAmounts,
    type SetProductExpiryTolerance,
    type SetProductImage,
    type SetProductMissing,
    type SetProductParent,
    type SetProductRemoving,
    type SetVariantImage,
    type TransferAmounts,
    type VariantAmount,
} from '~/schema';
import { requireSession } from '~/server/auth/session';
import { getProductHistoryData } from '~/server/data/actionHistory';
import { withinCatalogMutation } from '~/server/data/catalogChanges';
import { reportCatalogConflict } from '~/server/data/catalogConflict';
import { requireActiveGroupForWrite } from '~/server/data/catalogReferences';
import { moveProductOccurrences } from '~/server/data/common';
import { getGroups } from '~/server/data/groups';
import {
    addProduct,
    deleteProduct,
    getProductsWithYears,
    moveConsumedToRecycled,
    redoProduct,
    renameProduct,
    setAmounts,
    setImage,
    setMissing,
    setMissingBulk,
    setProductExpiryTolerance,
    setProductParent,
    setRemoving,
    setVariantImage,
    transferAmounts,
    undoProduct,
} from '~/server/data/products';
import { withDeferredImageDeletion } from '~/server/data/resolveImage';
import { withStagedImage, type ImageActionResult } from '~/server/data/stagedImages';
import { assertSuccess } from '~/server/data/utils';
import { getVariants } from '~/server/data/variants';
import { withinTransaction } from '~/server/db';

function requireStockAuthor(email: string | undefined): string {
    if (!email?.trim()) {
        throw new Error(SchemaError.Unauthorized);
    }
    return email;
}

export async function getProductsAction() {
    await requireSession();
    return withinTransaction(async (session) => {
        const data = await getProductsWithYears(session);
        const groups = await getGroups(session, true);
        const variants = await getVariants(session, true);
        return { ...data, groups, variants };
    });
}

export async function addProductAction(request: AddProduct): Promise<string | void> {
    const profile = await requireSession();
    const parsed = addProductSchema.parse(request);
    let createdId: string | undefined;
    await withinCatalogMutation(profile, { kind: 'product-updated', name: parsed.name }, (session) =>
        parsed.groupId
            ? addProduct(parsed, session, (id) => {
                  createdId = id;
              })
            : addProduct(parsed, session)
    ).then(assertSuccess);
    return createdId;
}

export async function deleteProductAction(request: DeleteProduct): Promise<void> {
    const profile = await requireSession();
    const parsed = deleteProductSchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'product-updated', name: parsed.name }, (session) =>
        deleteProduct(parsed, session)
    ).then(assertSuccess);
}

export async function renameProductAction(request: RenameProduct): Promise<void> {
    const profile = await requireSession();
    const parsed = renameProductSchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'product-updated', name: parsed.name }, (session) =>
        renameProduct(parsed, session)
    ).then(assertSuccess);
}

export async function moveProductAction(request: MoveProduct): Promise<void> {
    const profile = await requireSession();
    const parsed = moveProductSchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'product-updated', name: parsed.name }, (session) =>
        moveProductOccurrences(parsed, session)
    ).then(assertSuccess);
}

export async function setProductParentAction(request: SetProductParent): Promise<void> {
    const profile = await requireSession();
    const parsed = setProductParentSchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'product-updated', name: parsed.name }, (session) =>
        setProductParent(parsed, session)
    ).then(assertSuccess);
}

export async function setProductExpiryToleranceAction(request: SetProductExpiryTolerance): Promise<void> {
    const profile = await requireSession();
    const parsed = setProductExpiryToleranceSchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'product-updated', name: parsed.name }, (session) =>
        setProductExpiryTolerance(parsed, session)
    ).then(assertSuccess);
}

export async function setProductMissingAction(request: SetProductMissing): Promise<void> {
    const profile = await requireSession();
    const parsed = setProductMissingSchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'product-updated', name: parsed.name }, (session) =>
        setMissing(parsed, session)
    ).then(assertSuccess);
}

export async function applyReviewAction(request: ApplyReview): Promise<void> {
    const profile = await requireSession();
    const parsed = applyReviewSchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'catalog-updated' }, (session) =>
        setMissingBulk(parsed, session)
    ).then(assertSuccess);
}

export async function setProductRemovingAction(request: SetProductRemoving): Promise<void> {
    const profile = await requireSession();
    const parsed = setProductRemovingSchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'product-updated', name: parsed.name }, (session) =>
        setRemoving(parsed, session)
    ).then(assertSuccess);
}

export async function setProductImageAction(request: SetProductImage): Promise<ImageActionResult> {
    const profile = await requireSession();
    const parsed = setProductImageSchema.parse(request);
    return withStagedImage(parsed, profile?.email ?? '', async (resolved) => {
        if (resolved.image === undefined) {
            return;
        }
        await withDeferredImageDeletion(async (defer) => {
            await withinCatalogMutation(profile, { kind: 'product-updated', name: parsed.name }, (session) =>
                setImage(resolved, session, defer)
            ).then(assertSuccess);
        });
    });
}

export async function setVariantImageAction(request: SetVariantImage): Promise<ImageActionResult> {
    const profile = await requireSession();
    const parsed = setVariantImageSchema.parse(request);
    return withStagedImage(parsed, profile?.email ?? '', async (resolved) => {
        if (resolved.image === undefined) {
            return;
        }
        await withDeferredImageDeletion(async (defer) => {
            await withinCatalogMutation(profile, { kind: 'product-updated', name: parsed.name }, (session) =>
                setVariantImage(resolved, session, defer)
            ).then(assertSuccess);
        });
    });
}

function stockChange(request: SetAmounts, amounts: readonly VariantAmount[]): CatalogChangeDetail {
    const { name, year } = request;
    const first = amounts[0];
    if (
        first &&
        amounts.every((amount) => amount.recycled === false && amount.amount < 0 && amount.variant === first.variant)
    ) {
        return {
            kind: 'stock-consumed',
            name,
            year,
            variant: first.variant,
            amount: amounts.reduce((sum, amount) => sum - amount.amount, 0),
        };
    }
    return { kind: 'stock-updated', name };
}

export async function setAmountsAction(request: SetAmounts, strict?: boolean): Promise<void | CatalogConflictResult> {
    const profile = await requireSession();
    const user = requireStockAuthor(profile.email);
    const parsed = setAmountsSchema.parse(request);
    let detail: CatalogChangeDetail = { kind: 'stock-updated', name: parsed.name };
    const apply = () =>
        withinCatalogMutation(
            profile,
            () => detail,
            (session) =>
                strict === true
                    ? setAmounts(parsed, user, session, false, {
                          applied: (amounts) => {
                              detail = stockChange(parsed, amounts);
                          },
                      })
                    : setAmounts(parsed, user, session)
        ).then(assertSuccess);
    return reportCatalogConflict(strict === true, apply);
}

export async function setAmountsBatchAction(
    requests: SetAmounts[],
    strict?: boolean
): Promise<void | CatalogConflictResult> {
    const profile = await requireSession();
    const user = requireStockAuthor(profile.email);
    const parsed = setAmountsSchema.array().min(1).parse(requests);
    const first = parsed[0];
    if (
        parsed.some((request) =>
            request.productId || first.productId
                ? request.productId !== first.productId
                : request.group !== first.group || request.name !== first.name
        )
    ) {
        throw new Error('Invalid product batch');
    }
    if (
        (parsed.length > 1 && parsed.some((request) => request.year === 0)) ||
        new Set(parsed.map((request) => request.year)).size !== parsed.length
    ) {
        throw new Error('Invalid product years');
    }
    const apply = () =>
        withinCatalogMutation(profile, { kind: 'stock-updated', name: parsed[0].name }, async (session) => {
            for (const [index, request] of parsed.entries()) {
                const changed =
                    strict === true
                        ? await setAmounts(request, user, session, index > 0, { applied: () => undefined })
                        : await setAmounts(request, user, session, index > 0);
                await assertSuccess(changed);
            }
            return true;
        }).then(assertSuccess);
    return reportCatalogConflict(strict === true, apply);
}

export async function transferAmountsAction(request: TransferAmounts): Promise<void | CatalogConflictResult> {
    const profile = await requireSession();
    const user = requireStockAuthor(profile.email);
    const parsed = transferAmountsSchema.parse(request);
    return reportCatalogConflict(true, () =>
        withinCatalogMutation(profile, { kind: 'stock-updated', name: parsed.name }, async (session) => {
            if (!parsed.productId && !parsed.targetProductId) {
                for (const group of [...new Set([parsed.group, parsed.targetGroup])].sort()) {
                    await requireActiveGroupForWrite(group, session);
                }
            }
            return transferAmounts(parsed, user, session);
        }).then(assertSuccess)
    );
}

export async function moveConsumedToRecycledAction(request: MoveConsumedToRecycled): Promise<void> {
    const profile = await requireSession();
    const user = requireStockAuthor(profile.email);
    const parsed = moveConsumedToRecycledSchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'stock-updated', name: parsed.name }, (session) =>
        moveConsumedToRecycled(parsed, user, session)
    ).then(assertSuccess);
}

export async function undoProductAction(request: ProductYearIdentity): Promise<void> {
    const profile = await requireSession();
    const parsed = productYearIdentitySchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'stock-updated', name: parsed.name }, (session) =>
        undoProduct(parsed, session)
    ).then(assertSuccess);
}

export async function redoProductAction(request: ProductYearIdentity): Promise<void> {
    const profile = await requireSession();
    const parsed = productYearIdentitySchema.parse(request);
    return withinCatalogMutation(profile, { kind: 'stock-updated', name: parsed.name }, (session) =>
        redoProduct(parsed, session)
    ).then(assertSuccess);
}

export async function getProductHistory(request: ProductYearIdentity): Promise<ProductHistory> {
    await requireSession();
    const parsed = productYearIdentitySchema.parse(request);
    return withinTransaction((session) => getProductHistoryData(parsed, session));
}
