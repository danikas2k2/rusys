import { combineProductYears, getCombinedAmounts } from '~/common/utils/amounts';
import { collectDescendants } from '~/features/products/utils/collectDescendants';
import { getId } from '~/lib/utils/id';
import type { Product, RemovingYearAmounts, VariantAmount } from '~/schema';

export interface ProductGridNode {
    product: Product;
    hasChildren: boolean;
    expanded: boolean;
    // Always built, even while collapsed - the grid keeps a collapsed parent's children mounted
    // (just visually hidden via an animated Collapse) so expanding/collapsing can animate smoothly
    // instead of the subtree mounting and unmounting on every toggle.
    children: readonly ProductGridNode[];
    // The tile's own amounts when a leaf or expanded, or its own + every descendant's (at any
    // depth) while collapsed with children.
    totalAmounts: readonly VariantAmount[];
    // Whether any descendant (at any depth) has a non-empty amount - lets an expanded parent tile
    // with none of its own amounts avoid reading as "empty" when its children (shown separately,
    // not rolled into totalAmounts) actually have some.
    hasNonEmptyDescendant: boolean;
}

export const gridProductKey = ({ id, group, name }: Product): string => id ?? getId(group, name);

// A product being phased out ("removing") shouldn't count toward the tile's summary total -
// unlike the table, which keeps every year for its per-year columns.
function excludeRemoving(years: readonly RemovingYearAmounts[] | undefined) {
    return years?.filter((y) => !y.removing);
}

function getCleanTotal(
    productsYears: readonly (readonly RemovingYearAmounts[] | undefined)[]
): readonly VariantAmount[] {
    const combinedYears = combineProductYears(productsYears.map(excludeRemoving));
    return getCombinedAmounts(combinedYears) ?? [];
}

// Builds a recursive parent/children tree (unlike the table's flat, depth-indented rows) from the
// flat, already alphabetically-sorted `products` array, so the grid can nest a collapsed parent's
// rolled-up total tile above an inset sub-grid of its children once expanded.
export function buildProductGridTree(
    products: readonly Product[],
    expandedIds: ReadonlySet<string>
): readonly ProductGridNode[] {
    const childrenByParent = new Map<string, Product[]>();
    const roots: Product[] = [];
    const identities = new Set(products.map(gridProductKey));
    for (const p of products) {
        const parent = p.parentId ?? (p.parent ? getId(p.group, p.parent) : undefined);
        if (parent && identities.has(parent)) {
            childrenByParent.set(parent, [...(childrenByParent.get(parent) ?? []), p]);
        } else {
            roots.push(p);
        }
    }

    const build = (list: readonly Product[]): ProductGridNode[] =>
        list.map((p) => {
            const id = gridProductKey(p);
            const childProducts = childrenByParent.get(id) ?? [];
            const hasChildren = childProducts.length > 0;
            const expanded = !hasChildren || expandedIds.has(id);
            const descendants = hasChildren ? collectDescendants(id, childrenByParent, gridProductKey) : [];
            const hasNonEmptyDescendant = getCleanTotal(descendants.map((d) => d.years)).length > 0;

            return {
                product: p,
                hasChildren,
                expanded,
                children: hasChildren ? build(childProducts) : [],
                totalAmounts: expanded
                    ? getCleanTotal([p.years])
                    : getCleanTotal([p.years, ...descendants.map((d) => d.years)]),
                hasNonEmptyDescendant,
            };
        });

    return build(roots);
}
