import type { ClientSession } from 'mongodb';

import type { MoveProduct, RenameGroup, RenameVariant } from '~/schema';
import { deleteGroup, renameGroup } from '~/server/data/groups';
import { moveProduct } from '~/server/data/products';
import { deleteVariant, renameVariant } from '~/server/data/variants';

export const moveProductOccurrences = (request: MoveProduct, session: ClientSession): Promise<boolean> =>
    moveProduct(request, session);

export const renameVariantOccurrences = (request: RenameVariant, session: ClientSession): Promise<boolean> =>
    renameVariant(request, session);

export const deleteVariantOccurrences = (group: string, variant: string, session: ClientSession): Promise<boolean> =>
    deleteVariant(group, variant, session);

export const deleteGroupOccurrences = (group: string, session: ClientSession): Promise<boolean> =>
    deleteGroup(group, session);

export const renameGroupOccurrences = (request: RenameGroup, session: ClientSession): Promise<boolean> =>
    renameGroup(request, session);
