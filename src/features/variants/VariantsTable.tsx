import type { UniqueIdentifier } from '@dnd-kit/core';
import { Table, Title } from '@mantine/core';
import React, { useMemo } from 'react';

import { DraggableContent } from '~/components/common/DraggableContent';
import { Label } from '~/components/common/Label';
import { LoadableContent } from '~/components/common/LoadableContent';
import { SortableContent } from '~/components/common/SortableContent';
import { useReorderHandler } from '~/components/hooks/useReorderHandler';
import { useSetActiveContent } from '~/components/runtime/ActiveContentContext';
import { DragOverlayTable } from '~/components/table/DragOverlayTable';
import { useGroupFilter } from '~/features/filters/GroupFilterContext';
import { useQuickFilterPredicate } from '~/features/filters/hooks/useQuickFilterPredicate';
import { useQuickFilter } from '~/features/filters/QuickFilterContext';
import { useGetVariants } from '~/features/variants/hooks/useGetVariants';
import { useReorderVariants } from '~/features/variants/hooks/useReorderVariants';
import { useSortedVariants } from '~/features/variants/hooks/useSortedVariants';
import { useVariantsHasData } from '~/features/variants/hooks/useVariantsHasData';
import { VariantsRow } from '~/features/variants/VariantsRow';
import { getId, parseId } from '~/lib/utils/id';
import { mapOrder } from '~/lib/utils/mapOrder';
import type { Variant } from '~/schema';

import './VariantsTable.css';

const variantKey = ({ id, group, variant }: Variant) => id ?? getId(group, variant);

export function VariantsTable() {
    const [selectedGroup] = useGroupFilter();
    const [filter] = useQuickFilter();
    const quickFilter = useQuickFilterPredicate();
    const dragDisabled = !!filter.trim();

    const setActive = useSetActiveContent();
    const handleDragStart = () => setActive();

    const reorderVariants = useReorderVariants();
    const allVariants = useSortedVariants();
    const variantsInGroup = useMemo(
        () => allVariants.filter((v) => v.group === selectedGroup),
        [allVariants, selectedGroup]
    );
    const {
        items: variants,
        reordering,
        onDragEnd: handleDragEnd,
    } = useReorderHandler<Variant, Pick<Variant, 'id' | 'group' | 'groupId' | 'variant'>>({
        items: variantsInGroup,

        onReorder: (reordered, { group, groupId }) => {
            const byId = reordered.every(({ id }) => !!id);
            return reorderVariants({
                group,
                ...(groupId && { groupId }),
                variants: mapOrder(reordered, ({ id, variant }) => (byId ? id! : variant)),
                ...(byId && { byId }),
            });
        },

        equals: (a, b) => (a.id ?? getId(a.group, a.variant)) === (b.id ?? getId(b.group, b.variant)),

        resolve: (id: UniqueIdentifier) => {
            const found = variantsInGroup.find((variant) => variant.id === id);
            if (found) {
                return found;
            }
            const [group, variant] = parseId(id, 2);
            return { group, variant };
        },
    });

    const renderDragOverlay = (activeId: UniqueIdentifier, columns: number[]) => {
        const variant = variants.find((v) => variantKey(v) === activeId);
        return variant ? (
            <DragOverlayTable columns={columns}>
                <VariantsRow variant={variant} reordering={reordering} dragDisabled={dragDisabled} />
            </DragOverlayTable>
        ) : null;
    };

    return (
        <LoadableContent resourceKey="variants" loader={useGetVariants()} hasData={useVariantsHasData()}>
            <DraggableContent
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                renderDragOverlay={renderDragOverlay}
            >
                <Table layout="fixed" data-table="variants">
                    <Table.Thead>
                        <Table.Tr h="3rem">
                            <Table.Th w="2.2rem" />
                            <Table.Th>
                                <Title order={5}>
                                    <Label>Variant</Label>
                                </Title>
                            </Table.Th>
                            <Table.Th w="25%" ta="center">
                                <Label>Suffix</Label>
                            </Table.Th>
                        </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                        <SortableContent items={variants.map(variantKey)}>
                            {variants.map((variant) => (
                                <VariantsRow
                                    key={variantKey(variant)}
                                    variant={variant}
                                    reordering={reordering}
                                    dragDisabled={dragDisabled}
                                    hidden={!quickFilter(variant.variant)}
                                />
                            ))}
                        </SortableContent>
                    </Table.Tbody>
                </Table>
            </DraggableContent>
        </LoadableContent>
    );
}
