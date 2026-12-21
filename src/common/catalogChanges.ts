export type CatalogChangeDetail =
    | { kind: 'category-updated'; name: string }
    | { kind: 'category-renamed'; name: string; target: string }
    | { kind: 'variant-added' | 'variant-updated'; name: string }
    | { kind: 'variant-renamed'; name: string; target: string }
    | { kind: 'product-updated'; name: string }
    | { kind: 'stock-updated'; name: string }
    | { kind: 'stock-consumed'; name: string; year: number; variant: string; amount: number }
    | { kind: 'catalog-updated' | 'catalog-imported' };

export interface CatalogChange {
    actor: { name?: string; picture?: string };
    detail: CatalogChangeDetail;
}
