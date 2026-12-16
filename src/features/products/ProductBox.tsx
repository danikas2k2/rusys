import { Accordion, ActionIcon, Button, Group, Select, Stack, TextInput, type ComboboxItem } from '@mantine/core';
import { schemaResolver, useForm } from '@mantine/form';
import equal from 'fast-deep-equal';
import type React from 'react';
import {
    startTransition,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    ViewTransition,
} from 'react';

import { AddIcon, CancelIcon, DeleteIcon, MoveIcon, UpdateIcon } from '@icons';

import { isCatalogConflict } from '~/common/catalog';
import { formatExpiryTolerance, parseExpiryTolerance } from '~/common/utils/expiry';
import { CatalogEditConflict } from '~/components/common/CatalogEditConflict';
import { ConfirmableModal } from '~/components/common/ConfirmableModal';
import { IconButtonTooltip } from '~/components/common/IconButtonTooltip';
import { Label } from '~/components/common/Label';
import { useDialogTracking, useFormTracking } from '~/components/common/useUsageTracking';
import { ImageDropzone } from '~/components/images/ImageDropzone';
import { useStagedImage } from '~/components/images/useStagedImage';
import { ProductDialogIcon } from '~/components/products/ProductDialogIcon';
import { CategoryAvatar } from '~/features/filters/CategoryAvatar';
import { CategoryOption } from '~/features/filters/CategoryOption';
import { useGroupFilter } from '~/features/filters/GroupFilterContext';
import { GroupBox } from '~/features/groups/GroupBox';
import { useAddProduct } from '~/features/products/hooks/useAddProduct';
import { useEditProduct } from '~/features/products/hooks/useEditProduct';
import { useSetProductExpiryTolerance } from '~/features/products/hooks/useSetProductExpiryTolerance';
import { useSetProductImage } from '~/features/products/hooks/useSetProductImage';
import { useSetProductParent } from '~/features/products/hooks/useSetProductParent';
import { ProductAvatar } from '~/features/products/ProductAvatar';
import { ProductOption } from '~/features/products/ProductOption';
import { useLabels } from '~/lib/hooks/useLabels';
import { trackFaroEvent } from '~/lib/observability/faro';
import { getErrorMessage } from '~/lib/utils/errors';
import { mergeCatalogDraft } from '~/lib/utils/mergeCatalogDraft';
import { equals } from '~/lib/utils/names';
import { SchemaError, updateProductSchema, type Product, type UpdateProduct } from '~/schema';
import { catalogIdSchema } from '~/schema/names';
import { productEditSnapshot } from '~/schema/productEdit';
import { useGroups } from '~/store/groups';
import { useProducts } from '~/store/products';

import './ProductBox.css';

interface ProductBoxProps {
    opened?: boolean;
    id?: string;
    group?: string;
    groupId?: string;
    name?: string;
    parent?: string;
    parentId?: string;
    image?: string;
    expiryToleranceDays?: number;
    onClose: (group?: string, name?: string, productId?: string) => void;
    onAfterClose?: () => void;
    onDelete?: () => void;
    closeOnEscape?: boolean;
    closeOnClickOutside?: boolean;
    trapFocus?: boolean;
}

const NEW_CATEGORY_VALUE = ':new-category';

const groupKey = ({ group, groupId }: Pick<Product, 'group' | 'groupId'>) => groupId ?? group;
const parentKey = ({ parent, parentId }: Pick<Product, 'parent' | 'parentId'>) => parentId ?? parent;
const productKey = ({ name, id }: Pick<Product, 'name' | 'id'>) => id ?? name;

// A product's own descendants (at any depth) can't be picked as its parent - that would create a cycle.
function getDescendantKeys(products: readonly Product[], group: string, product: string): Set<string> {
    const childrenByParent = new Map<string, string[]>();
    for (const p of products) {
        const parent = parentKey(p);
        if (groupKey(p) === group && parent) {
            childrenByParent.set(parent, [...(childrenByParent.get(parent) ?? []), productKey(p)]);
        }
    }
    const descendants = new Set<string>();
    const stack = [product];
    while (stack.length) {
        for (const child of childrenByParent.get(stack.pop()!) ?? []) {
            if (!descendants.has(child)) {
                descendants.add(child);
                stack.push(child);
            }
        }
    }
    return descendants;
}

// Lists the group's products in the same parent -> children order as the products tree (rather
// than a flat alphabetical list), with a depth for indenting the option to match that structure.
function buildParentOptionNodes(
    products: readonly Product[],
    group: string,
    excluded: ReadonlySet<string>
): { product: Product; depth: number }[] {
    const allowed = products.filter((p) => groupKey(p) === group && !excluded.has(productKey(p)));
    const allowedKeys = new Set(allowed.map(productKey));

    const childrenByParent = new Map<string, Product[]>();
    const roots: Product[] = [];
    for (const p of allowed) {
        const parent = parentKey(p);
        if (parent && allowedKeys.has(parent)) {
            childrenByParent.set(parent, [...(childrenByParent.get(parent) ?? []), p]);
        } else {
            roots.push(p);
        }
    }

    const nodes: { product: Product; depth: number }[] = [];
    const walk = (list: readonly Product[], depth: number) => {
        for (const p of list) {
            nodes.push({ product: p, depth });
            walk(childrenByParent.get(productKey(p)) ?? [], depth + 1);
        }
    };
    walk(roots, 0);
    return nodes;
}

export function ProductBox({
    id: initialId,
    group: initialGroup = '',
    groupId: initialGroupId,
    name: initialName = '',
    parent: initialParent = '',
    parentId: initialParentId,
    image: initialImage = '',
    expiryToleranceDays: initialExpiryToleranceDays = 0,
    opened = false,
    onClose,
    onAfterClose,
    onDelete,
    closeOnEscape = true,
    closeOnClickOutside = true,
    trapFocus = true,
}: Readonly<ProductBoxProps>) {
    const [filterGroup] = useGroupFilter();
    const isEditing = !!initialGroup && !!initialName;
    const isMoving = isEditing && filterGroup && filterGroup !== initialGroup;

    useDialogTracking('product', opened);
    const _ = useLabels();
    const allGroups = useGroups();
    const groupsByKey = new Map(allGroups.map((g) => [g.id ?? g.group, g]));
    const initialGroupKey =
        initialGroupId ??
        allGroups.find((g) => g.group === (initialGroup || filterGroup))?.id ??
        (initialGroup || filterGroup || '');
    // Mirrors AmountVariantsTab's "New variant" option, opening GroupBox inline instead of
    // requiring a trip to the Groups page first. Uses a distinct sentinel rather than an empty
    // string - unlike AmountVariantsTab's Select (always controlled to value={null}), this one is
    // bound to the current category, and Mantine normalizes selecting an empty-string option to
    // onChange(null) rather than onChange(''), which would be indistinguishable from clearing.
    const categoryOptions = useMemo(
        () => [
            ...allGroups.map((g) => ({ value: g.id ?? g.group, label: g.group })),
            { value: NEW_CATEGORY_VALUE, label: _('New category') },
        ],
        [allGroups, _]
    );
    const products = useProducts();

    const [savedIdentity, setSavedIdentity] = useState({
        group: initialGroup,
        groupId: initialGroupId,
        name: initialName,
        productId: initialId,
    });
    const [base, setBase] = useState(() =>
        productEditSnapshot({
            id: initialId,
            parentId: initialParentId,
            parent: initialParent,
            expiryToleranceDays: initialExpiryToleranceDays,
            image: initialImage,
        })
    );
    const current = products.find(({ group, name, id }) =>
        savedIdentity.productId
            ? id === savedIdentity.productId
            : group === savedIdentity.group && name === savedIdentity.name
    );
    const latest = current ? productEditSnapshot(current) : undefined;
    const [observed, setObserved] = useState(false);
    const [imageRetry, setImageRetry] = useState(false);
    const identityChanged =
        current &&
        (current.name !== savedIdentity.name || (savedIdentity.groupId && current.groupId !== savedIdentity.groupId));
    const conflict =
        isEditing && (observed || !!savedIdentity.productId) && (!latest || identityChanged || !equal(base, latest));
    const savedDays = useRef(initialExpiryToleranceDays);
    const savedParent = useRef(initialParent);
    const form = useForm<UpdateProduct>({
        initialValues: {
            group: initialGroupKey,
            name: initialName,
            parent: initialParentId ?? initialParent,
            image: initialImage,
            expiryTolerance: formatExpiryTolerance(initialExpiryToleranceDays),
        },
        validate: schemaResolver(
            updateProductSchema
                .refine(
                    ({ group, name }) =>
                        (group === (savedIdentity.groupId ?? savedIdentity.group) && name === savedIdentity.name) ||
                        products.every((p) => !equals(groupKey(p), group) || !equals(p.name, name)),
                    { path: ['name'], error: SchemaError.NameAlreadyExists }
                )
                .refine(
                    ({ group }) =>
                        group === (savedIdentity.groupId ?? savedIdentity.group) ||
                        products.every(
                            (p) =>
                                groupKey(p) !== (savedIdentity.groupId ?? savedIdentity.group) ||
                                parentKey(p) !== (savedIdentity.productId ?? savedIdentity.name)
                        ),
                    { path: ['group'], error: SchemaError.CannotMoveProductWithChildren }
                ),
            { sync: true }
        ),
    });

    const usage = useFormTracking('product', opened);
    const formRef = useRef(form);
    useLayoutEffect(() => {
        formRef.current = form;
    });

    const [submitting, setSubmitting] = useState(false);
    const [loading, setLoading] = useState(false);
    const [advancedFieldsOpen, setAdvancedFieldsOpen] = useState(false);
    // A new product is created before its image can be saved. Remember it when the image request
    // fails so the next submit retries the image instead of attempting to create a duplicate.
    const [createdProduct, setCreatedProduct] = useState<{ group: string; name: string }>();

    const groupRef = useRef<HTMLInputElement>(null);
    const nameRef = useRef<HTMLInputElement>(null);
    const expiryToleranceRef = useRef<HTMLInputElement>(null);

    const openedEntry = useRef<string | undefined>(undefined);
    // The amount dialog supplies live props. Seed the draft once per opened entry.
    useEffect(() => {
        if (!opened) {
            openedEntry.current = undefined;
            return;
        }
        const identity = initialId ?? JSON.stringify([initialGroup, initialName]);
        if (openedEntry.current === identity) {
            return;
        }
        openedEntry.current = identity;
        savedDays.current = initialExpiryToleranceDays;
        savedParent.current = initialParentId ?? initialParent;
        setSavedIdentity({ group: initialGroup, groupId: initialGroupId, name: initialName, productId: initialId });
        setBase(
            productEditSnapshot({
                id: initialId,
                parentId: initialParentId,
                parent: initialParent,
                expiryToleranceDays: initialExpiryToleranceDays,
                image: initialImage,
            })
        );
        setObserved(false);
        setImageRetry(false);
        formRef.current.setValues({
            group: initialGroupKey,
            name: initialName,
            parent: initialParentId ?? initialParent,
            image: initialImage,
            expiryTolerance: formatExpiryTolerance(initialExpiryToleranceDays),
        });
        formRef.current.resetTouched();
        formRef.current.resetDirty();

        setSubmitting(false);
        setLoading(false);
        setCreatedProduct(undefined);
        setAdvancedFieldsOpen(false);
    }, [
        opened,
        initialId,
        initialGroup,
        initialGroupId,
        initialGroupKey,
        initialName,
        initialParent,
        initialParentId,
        initialImage,
        initialExpiryToleranceDays,
    ]);

    useEffect(() => {
        if (opened && current && equal(base, productEditSnapshot(current))) {
            // eslint-disable-next-line react-hooks/set-state-in-effect -- Track whether the opened record disappears from the live list.
            setObserved(true);
        }
    }, [opened, current, base]);

    const stagedImage = useStagedImage(opened, (image) => {
        formRef.current.setFieldValue('image', image);
        formRef.current.clearFieldError('image');
    });
    // Revalidate when group or name changes to show duplicate errors in real-time
    const groupValue = form.values.group;
    const nameValue = form.values.name;
    useEffect(() => {
        if (formRef.current.isTouched('name') || formRef.current.isTouched('group')) {
            formRef.current.validateField('name');
        }
    }, [groupValue, nameValue]);

    // Products in the selected category that can be picked as a parent - excludes the product
    // itself and any of its own descendants (picking one would create a cycle), ordered and
    // depth-annotated to mirror the products tree structure shown in the table.
    const parentOptionNodes = useMemo(() => {
        const editedProduct = savedIdentity.productId ?? savedIdentity.name;
        const excluded = getDescendantKeys(products, groupValue, editedProduct);
        excluded.add(editedProduct);
        return buildParentOptionNodes(products, groupValue, excluded);
    }, [products, groupValue, savedIdentity.productId, savedIdentity.name]);

    const parentByKey = useMemo(
        () => new Map(parentOptionNodes.map((node) => [productKey(node.product), node])),
        [parentOptionNodes]
    );

    const parentOptions = useMemo(
        () => parentOptionNodes.map(({ product }) => ({ value: productKey(product), label: product.name })),
        [parentOptionNodes]
    );

    const previousGroup = useRef(groupValue);
    // Changing categories can invalidate the parent selection. A remote change preserves the draft.
    useEffect(() => {
        if (
            previousGroup.current !== groupValue &&
            formRef.current.values.parent &&
            !parentByKey.has(formRef.current.values.parent)
        ) {
            formRef.current.setFieldValue('parent', '');
        }
        previousGroup.current = groupValue;
    }, [groupValue, parentByKey]);

    const addProduct = useAddProduct();
    const editProduct = useEditProduct();
    const setProductImage = useSetProductImage();
    const setProductParent = useSetProductParent();
    const setProductExpiryTolerance = useSetProductExpiryTolerance();

    const [addingCategory, setAddingCategory] = useState(false);
    const handleAddCategoryOpen = useCallback(() => setAddingCategory(true), []);
    // Mantine's Select keeps showing the clicked option's label as its search text regardless of
    // what `value` does afterwards, so the field visually shows "New category" (or blanks out)
    // for a moment here even though `form.values.group` is genuinely updated underneath - it
    // fully corrects itself the next time the dropdown is opened. Cosmetic only; TODO polish.
    const handleAddCategoryClose = useCallback((newGroup?: string, newGroupId?: string) => {
        setAddingCategory(false);
        if (newGroup) {
            formRef.current.setFieldValue('group', newGroupId ?? newGroup);
        }
    }, []);

    const resolve =
        latest && current
            ? (keepEdits: boolean) => {
                  const values: UpdateProduct = {
                      group: groupKey(current),
                      name: current.name,
                      parent: parentKey(current) ?? '',
                      image: latest.image,
                      expiryTolerance: formatExpiryTolerance(latest.expiryToleranceDays),
                  };
                  const draft = keepEdits ? mergeCatalogDraft(values, form.values, form.isDirty) : values;
                  if (!keepEdits) {
                      stagedImage.remove();
                      setImageRetry(false);
                  }
                  form.setValues(draft);
                  form.resetDirty(values);
                  form.clearErrors();
                  setSavedIdentity({
                      group: current.group,
                      groupId: current.groupId,
                      name: current.name,
                      productId: current.id,
                  });
                  setBase(latest);
              }
            : undefined;

    const handleSubmit = async (e: React.SubmitEvent) => {
        e.preventDefault();
        if (stagedImage.busy || submitting || conflict) {
            return;
        }
        trackFaroEvent('form_submitted', { form: 'product' });

        const validation = form.validate();
        if (validation.hasErrors) {
            for (const field of ['group', 'name', 'parent', 'image', 'expiryTolerance'] as const) {
                if (validation.errors[field]) {
                    trackFaroEvent('form_validation_failed', { form: 'product', field });
                }
            }
            // Focus first invalid field
            if (validation.errors.group) {
                // istanbul ignore next - ref.current is always assigned in React Testing Library
                groupRef.current?.focus();
            } else if (validation.errors.name) {
                // istanbul ignore next - ref.current is always assigned in React Testing Library
                nameRef.current?.focus();
            } else {
                // istanbul ignore next - ref.current is always assigned in React Testing Library
                expiryToleranceRef.current?.focus();
            }
            return;
        }
        const requestedParent = form.values.parent ?? '';
        const baseParent = base.parentId ?? base.parent;
        const savedGroup = savedIdentity.groupId ?? savedIdentity.group;
        if (
            requestedParent &&
            (requestedParent !== baseParent || form.values.group !== savedGroup) &&
            !parentByKey.has(requestedParent)
        ) {
            form.setFieldError('parent', SchemaError.NotFound);
            setAdvancedFieldsOpen(true);
            return;
        }

        setSubmitting(true);
        // Delay the loader to avoid flashing it for fast operations. The submit button is
        // disabled immediately via `submitting`, so the request cannot be started twice.
        const loadingTimeout = setTimeout(() => {
            setLoading(true);
        }, 300);

        let failedField: 'name' | 'image' = 'name';
        try {
            const values = updateProductSchema.parse(form.values);
            const expiryToleranceDays = parseExpiryTolerance(values.expiryTolerance)!;
            const selectedGroup = groupsByKey.get(values.group);
            if (!selectedGroup && catalogIdSchema.safeParse(values.group).success) {
                throw new Error(SchemaError.ConcurrentEdit);
            }
            const product = {
                group: selectedGroup?.group ?? values.group,
                name: values.name,
                ...(selectedGroup?.id && { groupId: selectedGroup.id }),
            };
            const parentProduct = parentByKey.get(requestedParent)?.product;
            const parentId = parentProduct?.id ?? (requestedParent === base.parentId ? base.parentId : undefined);
            const parent = parentProduct?.name ?? (parentId ? '' : requestedParent);
            const parentSelection = { parent: parent || undefined, ...(parentId && { parentId }) };
            let productId = savedIdentity.productId;
            if (isEditing) {
                const image = values.image !== base.image ? values.image : undefined;
                if (
                    values.group !== savedGroup ||
                    product.name !== savedIdentity.name ||
                    requestedParent !== baseParent ||
                    expiryToleranceDays !== base.expiryToleranceDays ||
                    image !== undefined
                ) {
                    if (image !== undefined) {
                        failedField = 'image';
                    }
                    const result = await editProduct({
                        source: {
                            group: savedIdentity.group,
                            name: savedIdentity.name,
                            ...(savedIdentity.productId && { productId: savedIdentity.productId }),
                            ...(savedIdentity.groupId && { groupId: savedIdentity.groupId }),
                        },
                        expected: base,
                        target: {
                            ...product,
                            parent,
                            ...(productId && { parentId: parentId ?? null }),
                            expiryToleranceDays,
                            image,
                        },
                    });
                    if (isCatalogConflict(result)) {
                        setObserved(true);
                        failedField = 'name';
                        throw new Error(SchemaError.ConcurrentEdit);
                    }
                    if (result?.imageUnavailable) {
                        setSavedIdentity({ ...product, groupId: product.groupId, productId });
                        setBase({
                            ...base,
                            parent: productId ? '' : parent,
                            ...(productId && { parentId: parentId ?? null }),
                            expiryToleranceDays,
                        });
                        form.resetDirty({ ...values, image: base.image });
                        setImageRetry(true);
                        throw new Error(SchemaError.ImageUnavailable);
                    }
                }
            } else {
                if (!createdProduct) {
                    const createdId = await addProduct({ ...product, ...parentSelection });
                    productId = typeof createdId === 'string' ? createdId : undefined;
                    savedParent.current = requestedParent;
                    setSavedIdentity({ ...product, groupId: product.groupId, productId });
                    setCreatedProduct(product);
                } else if (requestedParent !== savedParent.current) {
                    await setProductParent({
                        group: product.group,
                        name: product.name,
                        ...(productId && { productId }),
                        ...parentSelection,
                    });
                    savedParent.current = requestedParent;
                }
                const createdIdentity = { group: product.group, name: product.name, ...(productId && { productId }) };
                if (expiryToleranceDays !== savedDays.current) {
                    await setProductExpiryTolerance({ ...createdIdentity, days: expiryToleranceDays });
                    savedDays.current = expiryToleranceDays;
                }
                if (values.image !== initialImage) {
                    failedField = 'image';
                    await setProductImage({ ...createdIdentity, image: values.image });
                }
            }
            trackFaroEvent('form_result', { form: 'product', result: 'success' });
            if (productId) {
                onClose(product.group, product.name, productId);
            } else {
                onClose(product.group, product.name);
            }
        } catch (error) {
            trackFaroEvent('form_result', { form: 'product', result: 'error' });
            form.setFieldError(failedField, getErrorMessage(error));
            if (failedField === 'name') {
                // istanbul ignore next - ref.current is always assigned in React Testing Library
                nameRef.current?.focus();
            }
        } finally {
            clearTimeout(loadingTimeout);
            setSubmitting(false);
            setLoading(false);
        }
    };

    // Determine button content
    const getButtonContent = () => {
        if (isMoving || (isEditing && form.values.group !== (savedIdentity.groupId ?? savedIdentity.group))) {
            return {
                icon: <MoveIcon size={18} />,
                label: 'Move',
            };
        }
        if (isEditing) {
            return {
                icon: <UpdateIcon size={18} />,
                label: 'Update',
            };
        }
        return {
            icon: <AddIcon size={18} />,
            label: 'Add',
        };
    };

    const buttonContent = getButtonContent();

    return (
        <>
            <ConfirmableModal
                centered
                opened={opened}
                title={<ProductDialogIcon aria-label={_(isEditing ? 'Edit entry' : 'Add new entry')} />}
                withCloseButton
                isDirty={() => formRef.current.isDirty()}
                onClose={() => onClose()}
                closeOnEscape={closeOnEscape && !loading}
                closeOnClickOutside={closeOnClickOutside && !loading}
                trapFocus={trapFocus && !addingCategory}
                closeButtonProps={{ 'aria-label': _('Close') }}
                onExitTransitionEnd={onAfterClose}
            >
                {(handleClose) => (
                    <form onSubmit={handleSubmit}>
                        <Stack>
                            {conflict && (
                                <CatalogEditConflict
                                    resolve={resolve}
                                    dirty={form.isDirty()}
                                    disabled={submitting || stagedImage.busy}
                                />
                            )}
                            <Select
                                ref={groupRef}
                                label={_('Category')}
                                placeholder={_('Select category')}
                                data={categoryOptions}
                                renderOption={({ option }: { option: ComboboxItem }) =>
                                    option.value === NEW_CATEGORY_VALUE ? (
                                        <Group gap="xs" data-separator={!!allGroups.length}>
                                            <AddIcon size={14} />
                                            {option.label}
                                        </Group>
                                    ) : (
                                        <CategoryOption option={option} image={groupsByKey.get(option.value)?.image} />
                                    )
                                }
                                leftSection={
                                    form.values.group ? (
                                        <CategoryAvatar
                                            image={groupsByKey.get(form.values.group)?.image}
                                            label={groupsByKey.get(form.values.group)?.group ?? form.values.group}
                                        />
                                    ) : undefined
                                }
                                withAsterisk
                                withAlignedLabels
                                checkIconPosition="left"
                                disabled={loading || !!createdProduct || imageRetry}
                                searchable
                                {...form.getInputProps('group')}
                                onBlur={() => {
                                    form.getInputProps('group').onBlur();
                                    usage.field('group', form.isDirty('group'));
                                }}
                                error={typeof form.errors.group === 'string' ? _(form.errors.group) : form.errors.group}
                                onChange={(value) =>
                                    value === NEW_CATEGORY_VALUE
                                        ? handleAddCategoryOpen()
                                        : form.setFieldValue('group', value ?? '')
                                }
                            />
                            <TextInput
                                ref={nameRef}
                                data-autofocus
                                label={_('Title')}
                                placeholder={_('Enter name')}
                                withAsterisk
                                disabled={loading || !!createdProduct || imageRetry}
                                {...form.getInputProps('name')}
                                onBlur={() => {
                                    form.getInputProps('name').onBlur();
                                    usage.field('name', form.isDirty('name'));
                                }}
                                error={typeof form.errors.name === 'string' ? _(form.errors.name) : form.errors.name}
                            />
                            <ImageDropzone
                                key={opened ? 'open' : 'closed'}
                                image={
                                    stagedImage.progress !== undefined || form.values.image.startsWith('upload:')
                                        ? stagedImage.preview
                                        : form.values.image
                                }
                                label={_('Product image')}
                                onDrop={stagedImage.drop}
                                progress={stagedImage.progress}
                                onBusyChange={stagedImage.setReading}
                                onRemove={stagedImage.remove}
                                disabled={loading}
                                error={typeof form.errors.image === 'string' ? _(form.errors.image) : form.errors.image}
                            />
                            <Accordion
                                value={advancedFieldsOpen ? 'additional-details' : null}
                                onChange={(value) =>
                                    startTransition(() => setAdvancedFieldsOpen(value === 'additional-details'))
                                }
                                className="ProductBox-advancedFields"
                                variant="contained"
                                radius="md"
                            >
                                <ViewTransition update="product-advanced-update" default="none">
                                    <Accordion.Item value="additional-details" data-product-advanced-fields>
                                        <Accordion.Control>
                                            <Label>Additional details</Label>
                                        </Accordion.Control>
                                        <Accordion.Panel>
                                            <Stack gap="sm">
                                                <Select
                                                    label={_('Parent product')}
                                                    placeholder={_('No parent')}
                                                    data={parentOptions}
                                                    renderOption={({ option }: { option: ComboboxItem }) => (
                                                        <ProductOption
                                                            option={option}
                                                            image={parentByKey.get(option.value)?.product.image}
                                                            depth={parentByKey.get(option.value)!.depth}
                                                        />
                                                    )}
                                                    leftSection={
                                                        form.values.parent ? (
                                                            <ProductAvatar
                                                                image={
                                                                    parentByKey.get(form.values.parent)?.product.image
                                                                }
                                                                label={
                                                                    parentByKey.get(form.values.parent)?.product.name ??
                                                                    current?.parent ??
                                                                    form.values.parent
                                                                }
                                                            />
                                                        ) : undefined
                                                    }
                                                    withAlignedLabels
                                                    clearable={!!form.values.parent}
                                                    searchable
                                                    disabled={loading}
                                                    {...form.getInputProps('parent')}
                                                    onBlur={() => {
                                                        form.getInputProps('parent').onBlur();
                                                        usage.field('parent', form.isDirty('parent'));
                                                    }}
                                                    onChange={(value) => form.setFieldValue('parent', value ?? '')}
                                                    error={
                                                        typeof form.errors.parent === 'string'
                                                            ? _(form.errors.parent)
                                                            : form.errors.parent
                                                    }
                                                />
                                                <TextInput
                                                    ref={expiryToleranceRef}
                                                    label={_('Expiry tolerance')}
                                                    description={_('Examples: 7, 2 sav, 3 men, 1 m.')}
                                                    disabled={loading}
                                                    {...form.getInputProps('expiryTolerance')}
                                                    onBlur={() => {
                                                        form.getInputProps('expiryTolerance').onBlur();
                                                        usage.field('expiryTolerance', form.isDirty('expiryTolerance'));
                                                    }}
                                                    error={
                                                        typeof form.errors.expiryTolerance === 'string'
                                                            ? _(form.errors.expiryTolerance)
                                                            : form.errors.expiryTolerance
                                                    }
                                                />
                                            </Stack>
                                        </Accordion.Panel>
                                    </Accordion.Item>
                                </ViewTransition>
                            </Accordion>
                            <Group justify={isEditing && onDelete ? 'space-between' : 'flex-end'} mt="md" wrap="nowrap">
                                {isEditing && onDelete && (
                                    <IconButtonTooltip>
                                        <ActionIcon
                                            variant="outline"
                                            color="negative"
                                            size="lg"
                                            disabled={loading || conflict}
                                            onClick={onDelete}
                                            aria-label={_('Remove')}
                                        >
                                            <DeleteIcon size={18} />
                                        </ActionIcon>
                                    </IconButtonTooltip>
                                )}
                                <Group gap="sm" wrap="nowrap">
                                    <Button
                                        variant="outline"
                                        color="gray"
                                        disabled={loading}
                                        leftSection={<CancelIcon size={18} />}
                                        onClick={handleClose}
                                    >
                                        <Label>Cancel</Label>
                                    </Button>
                                    <Button
                                        type="submit"
                                        disabled={submitting || stagedImage.busy || conflict}
                                        loading={loading}
                                        leftSection={buttonContent.icon}
                                        {...(!isEditing ? { color: 'positive', 'data-color': 'positive' } : {})}
                                    >
                                        <Label>{buttonContent.label}</Label>
                                    </Button>
                                </Group>
                            </Group>
                        </Stack>
                    </form>
                )}
            </ConfirmableModal>
            {addingCategory && <GroupBox opened onClose={handleAddCategoryClose} />}
        </>
    );
}
