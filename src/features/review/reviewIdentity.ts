import { getId } from '~/lib/utils/id';
import type { Product } from '~/schema';

export function reviewProductKey({ id, group, name }: Product): string {
    return id ?? getId(group, name);
}
