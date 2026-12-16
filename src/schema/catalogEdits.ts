import z from 'zod';

import type { Group } from '~/schema/groups';
import { DEFAULT_UNITS, variantUnits, type Variant } from '~/schema/variants';

export const groupEditSchema = z.strictObject({
    annual: z.boolean(),
    review: z.boolean(),
    image: z.string(),
});

export const variantEditSchema = z.strictObject({
    suffix: z.string(),
    count: z.number().optional(),
    units: variantUnits,
});

export type GroupEdit = z.infer<typeof groupEditSchema>;
export type VariantEdit = z.infer<typeof variantEditSchema>;

export function groupEdit(group: Pick<Group, 'annual' | 'review' | 'image'>): GroupEdit {
    return { annual: group.annual ?? true, review: group.review ?? false, image: group.image ?? '' };
}

export function variantEdit(variant: Pick<Variant, 'suffix' | 'count' | 'units'>): VariantEdit {
    return { suffix: variant.suffix ?? '', count: variant.count, units: variant.units ?? DEFAULT_UNITS };
}
