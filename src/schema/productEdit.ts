import z from 'zod';

import { catalogIdSchema, parentProductName } from '~/schema/names';
import { productIdentitySchema, setProductExpiryToleranceSchema, type Product } from '~/schema/products';

const expectedProductEditSchema = z.strictObject({
    parent: z.string(),
    parentId: catalogIdSchema.nullable().optional(),
    expiryToleranceDays: z.number(),
    image: z.string(),
});

export const productEditRequestSchema = z.strictObject({
    source: productIdentitySchema.safeExtend({ groupId: catalogIdSchema.optional() }),
    expected: expectedProductEditSchema,
    target: productIdentitySchema.safeExtend({
        parent: parentProductName,
        groupId: catalogIdSchema.optional(),
        parentId: catalogIdSchema.nullable().optional(),
        expiryToleranceDays: setProductExpiryToleranceSchema.shape.days,
        image: z.string().optional(),
    }),
});

export type ProductEditRequest = z.infer<typeof productEditRequestSchema>;

export function productEditSnapshot(
    product: Pick<Product, 'id' | 'parentId' | 'parent' | 'expiryToleranceDays' | 'image'>
): ProductEditRequest['expected'] {
    return {
        parent: product.id ? '' : (product.parent ?? ''),
        ...(product.id ? { parentId: product.parentId ?? null } : {}),
        expiryToleranceDays: product.expiryToleranceDays ?? 0,
        image: product.image ?? '',
    };
}
