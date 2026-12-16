import { Alert, Button, Group, Select, Stack, Text, type ComboboxItem } from '@mantine/core';
import type React from 'react';
import { useCallback, useMemo, useState } from 'react';

import { AddIcon, CancelIcon, MoveIcon } from '@icons';

import { useDialogTracking } from '~/components/common/useUsageTracking';
import { CategoryAvatar } from '~/features/filters/CategoryAvatar';
import { useTransferAmounts } from '~/features/products/hooks/useTransferAmounts';
import { ProductBox } from '~/features/products/ProductBox';
import { ProductOption } from '~/features/products/ProductOption';
import { useLabels } from '~/lib/hooks/useLabels';
import { trackFaroEvent } from '~/lib/observability/faro';
import { getErrorMessage } from '~/lib/utils/errors';
import { SchemaError, type Product, type VariantAmount } from '~/schema';
import { useGroups } from '~/store/groups';
import { useProducts } from '~/store/products';

import './MoveVariantsBox.css';

const GROUP_PREFIX = ':group:';
const PRODUCT_PREFIX = ':product:';
const NEW_PRODUCT = ':new-product';

function productOptionKey(product: Pick<Product, 'id' | 'group' | 'name'>): string {
    return product.id ? `${PRODUCT_PREFIX}${product.id}` : `${PRODUCT_PREFIX}${product.group}:${product.name}`;
}

function buildProductOptionNodes(
    products: readonly Product[],
    group: string,
    excludedName: string | undefined,
    excludedId: string | undefined
): { product: Product; depth: number }[] {
    const allowed = products.filter(
        (product) => product.group === group && (excludedId ? product.id !== excludedId : product.name !== excludedName)
    );
    const parents = new Set(allowed.map((product) => product.id ?? product.name));
    const childrenByParent = new Map<string, Product[]>();
    const roots: Product[] = [];
    for (const product of allowed) {
        const parent = product.parentId ?? product.parent;
        if (parent && parents.has(parent)) {
            childrenByParent.set(parent, [...(childrenByParent.get(parent) ?? []), product]);
        } else {
            roots.push(product);
        }
    }

    const nodes: { product: Product; depth: number }[] = [];
    const addNodes = (items: readonly Product[], depth: number) => {
        for (const product of items) {
            nodes.push({ product, depth });
            addNodes(childrenByParent.get(product.id ?? product.name) ?? [], depth + 1);
        }
    };
    addNodes(roots, 0);
    return nodes;
}

interface MoveVariantsBoxProps {
    group: string;
    name: string;
    productId?: string;
    year: number;
    amounts: readonly VariantAmount[];
    stockChanged?: boolean;
    onCancel: () => void;
    onMoved: () => void;
}

export function MoveVariantsBox({
    group,
    name,
    productId,
    year,
    amounts,
    stockChanged = false,
    onCancel,
    onMoved,
}: MoveVariantsBoxProps): React.ReactElement {
    useDialogTracking('move_variants', true);
    const _ = useLabels();
    const groups = useGroups();
    const products = useProducts();
    const transferAmounts = useTransferAmounts();
    const [target, setTarget] = useState<string | null>(null);
    const [dropdownOpened, setDropdownOpened] = useState(false);
    const [addingProduct, setAddingProduct] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [conflict, setConflict] = useState(false);

    const groupImageByName = useMemo(() => new Map(groups.map((entry) => [entry.group, entry.image])), [groups]);
    const groupNames = useMemo(
        () => [group, ...groups.map((entry) => entry.group).filter((groupName) => groupName !== group)],
        [group, groups]
    );
    const { options, productNodesByValue } = useMemo(() => {
        const result: ComboboxItem[] = [{ value: NEW_PRODUCT, label: _('New product') }];
        const nodesByValue = new Map<string, { product: Product; depth: number }>();
        for (const groupName of groupNames) {
            const groupProductNodes = buildProductOptionNodes(
                products,
                groupName,
                groupName === group ? name : undefined,
                productId
            );
            if (!groupProductNodes.length && groupName !== group) {
                continue;
            }
            result.push({ value: `${GROUP_PREFIX}${groupName}`, label: groupName, disabled: true });
            for (const node of groupProductNodes) {
                const value = productOptionKey(node.product);
                result.push({ value, label: node.product.name });
                nodesByValue.set(value, node);
            }
        }
        return { options: result, productNodesByValue: nodesByValue };
    }, [_, group, groupNames, name, productId, products]);

    const targetProduct = target ? productNodesByValue.get(target)?.product : undefined;

    const handleTargetChange = useCallback((value: string | null) => {
        if (value === NEW_PRODUCT) {
            setAddingProduct(true);
            return;
        }
        trackFaroEvent('form_field_changed', { form: 'move_variants', field: 'target' });
        setTarget(value);
    }, []);
    const handleNewProductClose = useCallback((newGroup?: string, newName?: string, id?: string) => {
        setAddingProduct(false);
        if (newGroup && newName) {
            setTarget(productOptionKey({ group: newGroup, name: newName, id }));
            setDropdownOpened(false);
        }
    }, []);
    const handleCancel = useCallback(() => {
        setTarget(null);
        onCancel();
    }, [onCancel]);
    const handleMove = useCallback(async () => {
        if (!targetProduct || stockChanged) {
            return;
        }
        trackFaroEvent('form_submitted', { form: 'move_variants' });
        setSubmitting(true);
        setConflict(false);
        try {
            await transferAmounts({
                group,
                name,
                ...(productId ? { productId } : {}),
                year,
                targetGroup: targetProduct.group,
                targetName: targetProduct.name,
                ...(targetProduct.id ? { targetProductId: targetProduct.id } : {}),
                amounts,
            });
            trackFaroEvent('form_result', { form: 'move_variants', result: 'success' });
            setTarget(null);
            onMoved();
        } catch (error) {
            trackFaroEvent('form_result', { form: 'move_variants', result: 'error' });
            if (getErrorMessage(error) === SchemaError.ConcurrentEdit) {
                setConflict(true);
            } else {
                throw error;
            }
        } finally {
            setSubmitting(false);
        }
    }, [amounts, group, name, onMoved, productId, stockChanged, targetProduct, transferAmounts, year]);

    const targetIsOtherGroup = !!targetProduct && targetProduct.group !== group;

    return (
        <>
            <Stack gap="xs">
                <Select
                    label={_('Move to')}
                    placeholder={_('Select product')}
                    data={options}
                    value={target}
                    onChange={handleTargetChange}
                    dropdownOpened={dropdownOpened}
                    onDropdownOpen={() => setDropdownOpened(true)}
                    onDropdownClose={() => setDropdownOpened(false)}
                    searchable
                    clearable
                    maxDropdownHeight={280}
                    comboboxProps={{ position: 'top', middlewares: { flip: false } }}
                    renderOption={({ option }) => {
                        if (option.value.startsWith(GROUP_PREFIX)) {
                            return (
                                <Group gap="xs" wrap="nowrap" fw={600} data-product-group-option>
                                    <CategoryAvatar image={groupImageByName.get(option.label)} label={option.label} />
                                    {option.label}
                                </Group>
                            );
                        }
                        if (option.value === NEW_PRODUCT) {
                            return (
                                <Group gap="xs" data-new-product-option>
                                    <AddIcon size={14} />
                                    {option.label}
                                </Group>
                            );
                        }
                        const node = productNodesByValue.get(option.value);
                        return (
                            <ProductOption option={option} image={node?.product.image} depth={(node?.depth ?? 0) + 1} />
                        );
                    }}
                />
                {stockChanged && (
                    <Alert color="yellow" role="alert">
                        {_('There is less stock available now. Cancel and select the variants again.')}
                    </Alert>
                )}
                {conflict && !stockChanged && (
                    <Alert color="yellow" role="alert">
                        {_(SchemaError.ConcurrentEdit)}
                    </Alert>
                )}
                {targetIsOtherGroup && (
                    <Alert color="blue" variant="light">
                        <Text size="sm">
                            {_('Variants will be copied to')} {targetProduct!.group}.
                        </Text>
                    </Alert>
                )}
                <Group className="amount-box-actions" justify="center" gap="xs">
                    <Button
                        variant="default"
                        size="sm"
                        leftSection={<CancelIcon size={16} />}
                        onClick={handleCancel}
                        disabled={submitting}
                    >
                        {_('Cancel')}
                    </Button>
                    <Button
                        size="sm"
                        leftSection={<MoveIcon size={16} />}
                        onClick={handleMove}
                        disabled={!targetProduct || stockChanged || submitting}
                        loading={submitting}
                    >
                        {_('Move')}
                    </Button>
                </Group>
            </Stack>
            <ProductBox
                opened={addingProduct}
                group={group}
                onClose={handleNewProductClose}
                closeOnEscape={false}
                closeOnClickOutside={false}
            />
        </>
    );
}
