import { Checkbox, Table, Title } from '@mantine/core';
import { isEmpty } from 'lodash';
import React from 'react';

import { useQuickFilterPredicate } from '~/features/filters/hooks/useQuickFilterPredicate';
import { reviewProductKey } from '~/features/review/reviewIdentity';
import { ReviewProductRow } from '~/features/review/ReviewProductRow';
import { UntouchedCheckboxIcon } from '~/features/review/UntouchedCheckboxIcon';
import { useProducts } from '~/store/products';

import './ReviewTable.css';

interface ReviewTableProps {
    group: string;
    groupId?: string;
    touched: boolean;
    touchedKeys?: ReadonlySet<string>;
    checkedKeys: ReadonlySet<string>;
    onToggle: (key: string, checked: boolean) => void;
    onSelectAll: (keys: readonly string[], checked: boolean) => void;
    onReset: (keys: readonly string[]) => void;
}

export function ReviewTable({
    group,
    groupId = group,
    touched,
    touchedKeys,
    checkedKeys,
    onToggle,
    onSelectAll,
    onReset,
}: ReviewTableProps) {
    const quickFilter = useQuickFilterPredicate();

    // Nothing to physically confirm for a product with no recorded stock at all.
    const products = useProducts().filter((p) => (p.groupId ?? p.group) === groupId && !isEmpty(p.years));
    const keys = products.map(reviewProductKey);
    const visibleProducts = products.filter((product) => quickFilter(product.name));
    const rows = { sm: Math.ceil(visibleProducts.length / 2), lg: Math.ceil(visibleProducts.length / 3) };

    const checkedCount = keys.filter((key) => checkedKeys.has(key)).length;
    const allChecked = touched && keys.length > 0 && checkedCount === keys.length;
    const mixed = touched && checkedCount > 0 && checkedCount < keys.length;

    const handleMasterToggle = () => {
        if (touched && allChecked) {
            // all checked -> untouched
            onReset(keys);
        } else if (touched && !mixed) {
            // all unchecked -> all checked
            onSelectAll(keys, true);
        } else {
            // untouched -> all unchecked, or mixed -> all unchecked
            onSelectAll(keys, false);
        }
    };

    return (
        <Table layout="fixed" data-table="review">
            <Table.Thead>
                <Table.Tr>
                    <Table.Th>
                        <Checkbox
                            variant="outline"
                            checked={allChecked}
                            indeterminate={mixed}
                            icon={touched ? undefined : UntouchedCheckboxIcon}
                            onChange={handleMasterToggle}
                            data-untouched={!touched}
                            label={<Title order={1}>{group}</Title>}
                        />
                    </Table.Th>
                </Table.Tr>
            </Table.Thead>
            <Table.Tbody
                style={{
                    '--review-grid-rows': Math.max(1, visibleProducts.length),
                    '--review-grid-rows-sm': Math.max(1, rows.sm),
                    '--review-grid-rows-lg': Math.max(1, rows.lg),
                }}
            >
                {products.map((p) => (
                    <ReviewProductRow
                        key={reviewProductKey(p)}
                        product={p}
                        checked={checkedKeys.has(reviewProductKey(p))}
                        touched={touched && (touchedKeys?.has(reviewProductKey(p)) ?? true)}
                        onToggle={onToggle}
                        hidden={!quickFilter(p.name)}
                        gridIndex={visibleProducts.indexOf(p)}
                        gridRows={rows}
                    />
                ))}
            </Table.Tbody>
        </Table>
    );
}
