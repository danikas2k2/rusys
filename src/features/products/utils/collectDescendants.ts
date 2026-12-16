import type { Product } from '~/schema';

// Walks the parent-to-children map to gather every descendant of the given product.
export function collectDescendants(
    key: string,
    childrenByParent: ReadonlyMap<string, readonly Product[]>,
    getKey: (product: Product) => string
): Product[] {
    const descendants: Product[] = [];
    const stack = [key];
    while (stack.length) {
        for (const child of childrenByParent.get(stack.pop()!) ?? []) {
            descendants.push(child);
            stack.push(getKey(child));
        }
    }
    return descendants;
}
