import type { Product, ProductIdentity } from '~/schema';

export const CATALOG_SCHEMA_VERSION = 2;

export const CATALOG_CONFLICT = { conflict: true } as const;
export type CatalogConflictResult = typeof CATALOG_CONFLICT;

export function isCatalogConflict(result: unknown): result is CatalogConflictResult {
    return typeof result === 'object' && result !== null && 'conflict' in result && result.conflict === true;
}

export function matchesProduct(
    product: Pick<Product, 'id' | 'group' | 'name'>,
    { group, name, productId }: ProductIdentity
): boolean {
    return productId ? product.id === productId : product.group === group && product.name === name;
}

export function productKeyParts({ group, name, productId }: ProductIdentity): readonly string[] {
    return productId ? [productId] : [group, name];
}
