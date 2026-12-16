import { ActionIcon, Button, Group, NumberInput, Select, Stack, TextInput, type ComboboxItem } from '@mantine/core';
import { schemaResolver, useForm } from '@mantine/form';
import equal from 'fast-deep-equal';
import type React from 'react';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { AddIcon, CancelIcon, DeleteIcon, DuplicateIcon, UpdateIcon, VariantsNavIcon } from '@icons';

import { CatalogEditConflict } from '~/components/common/CatalogEditConflict';
import { ConfirmableModal } from '~/components/common/ConfirmableModal';
import { DialogIcon } from '~/components/common/DialogIcon';
import { IconButtonTooltip } from '~/components/common/IconButtonTooltip';
import { Label } from '~/components/common/Label';
import { useDialogTracking, useFormTracking } from '~/components/common/useUsageTracking';
import { CategoryAvatar } from '~/features/filters/CategoryAvatar';
import { CategoryOption } from '~/features/filters/CategoryOption';
import { useGroupFilter } from '~/features/filters/GroupFilterContext';
import { GroupBox } from '~/features/groups/GroupBox';
import { useCopyVariant } from '~/features/variants/hooks/useCopyVariant';
import { useRenameVariant } from '~/features/variants/hooks/useRenameVariant';
import { useUpdateVariant } from '~/features/variants/hooks/useUpdateVariant';
import { useLabels } from '~/lib/hooks/useLabels';
import { trackFaroEvent } from '~/lib/observability/faro';
import { deriveVariantKey } from '~/lib/utils/deriveVariantKey';
import { getErrorMessage } from '~/lib/utils/errors';
import { mergeCatalogDraft } from '~/lib/utils/mergeCatalogDraft';
import { equals } from '~/lib/utils/names';
import { createVariantSchema, DEFAULT_UNITS, SchemaError, type VariantIdentity, type VariantUnits } from '~/schema';
import { variantEdit } from '~/schema/catalogEdits';
import { catalogIdSchema } from '~/schema/names';
import { useGroups } from '~/store/groups';
import { useVariants } from '~/store/variants';

const UNITS_OPTIONS: { value: VariantUnits; label: string }[] = [
    { value: 'vnt', label: 'vnt' },
    { value: 'l', label: 'l' },
    { value: 'kg', label: 'kg' },
];

const MIN_COUNT = 0.001;
const NEW_CATEGORY_VALUE = ':new-category';

interface VariantBoxProps {
    opened?: boolean;
    group?: string;
    groupId?: string;
    id?: string;
    lockGroup?: boolean;
    variant?: string;
    suffix?: string;
    count?: number;
    units?: VariantUnits;
    onClose: (group?: string, variant?: string, variantId?: string) => void;
    onAfterClose?: () => void;
    onDelete?: () => void;
    closeOnEscape?: boolean;
    closeOnClickOutside?: boolean;
}

function resolveInitialName(variant: string, count: number | undefined, units: VariantUnits): string {
    return count && variant === deriveVariantKey(count, units) ? '' : variant;
}

export function VariantBox({
    group: initialGroup = '',
    groupId: initialGroupId,
    id,
    lockGroup = false,
    variant: initialVariant = '',
    suffix: initialSuffix = '',
    count: initialCount,
    units: initialUnits,
    opened,
    onClose,
    onAfterClose,
    onDelete,
    closeOnEscape = true,
    closeOnClickOutside = true,
}: Readonly<VariantBoxProps>) {
    const [filterGroup] = useGroupFilter();
    const isEditing = !!initialGroup && !!initialVariant;
    const isCopying = isEditing && filterGroup && filterGroup !== initialGroup;

    useDialogTracking('variant', !!opened);
    const _ = useLabels();
    const allGroups = useGroups();
    const initialGroupKey =
        initialGroupId ??
        allGroups.find(({ group }) => group === (initialGroup || filterGroup))?.id ??
        (initialGroup || filterGroup || '');
    const groupsByKey = new Map(allGroups.map((group) => [group.id ?? group.group, group]));
    const categoryOptions = useMemo(
        () => [
            ...allGroups.map((group) => ({ value: group.id ?? group.group, label: group.group })),
            { value: NEW_CATEGORY_VALUE, label: _('New category') },
        ],
        [allGroups, _]
    );
    const variants = useVariants();

    const initialUnitsResolved = initialUnits ?? DEFAULT_UNITS;
    const initialName = resolveInitialName(initialVariant, initialCount, initialUnitsResolved);
    const [base, setBase] = useState(() =>
        variantEdit({ suffix: initialSuffix, count: initialCount, units: initialUnits })
    );
    const [observed, setObserved] = useState(false);
    const [savedVariant, setSavedVariant] = useState(initialVariant);
    const current = variants.find((variant) =>
        id ? variant.id === id : variant.group === initialGroup && variant.variant === savedVariant
    );
    const latest = current ? variantEdit(current) : undefined;
    const conflict = isEditing && observed && (!latest || current?.variant !== savedVariant || !equal(base, latest));
    const sourceGroup = current?.group ?? initialGroup;

    const form = useForm<{
        group: string;
        name: string;
        suffix: string;
        count: number | string | undefined;
        units: VariantUnits;
    }>({
        initialValues: {
            group: initialGroupKey,
            name: initialName,
            suffix: initialSuffix,
            count: initialCount,
            units: initialUnitsResolved,
        },
        validate: (values) => {
            // NumberInput uses strings for empty and incomplete numeric values.
            const errors = schemaResolver(
                createVariantSchema.refine(
                    ({ group, variant }: VariantIdentity) =>
                        (group === sourceGroup && variant === savedVariant) ||
                        variants.every((v) => !equals(v.group, group) || !equals(v.variant, variant)),
                    { path: ['name'], error: SchemaError.VariantAlreadyExists }
                ),
                { sync: true }
            )({
                ...values,
                group:
                    groupsByKey.get(values.group)?.group ??
                    (initialGroupId === values.group ? sourceGroup : values.group),
                count: typeof values.count === 'number' ? values.count : undefined,
            });

            return typeof values.count === 'string' && values.count !== ''
                ? { ...errors, count: SchemaError.AmountRequired }
                : errors;
        },
    });

    const usage = useFormTracking('variant', !!opened);
    const formRef = useRef(form);
    useLayoutEffect(() => {
        formRef.current = form;
    });

    const [submitting, setSubmitting] = useState(false);
    const [loading, setLoading] = useState(false);
    const groupRef = useRef<HTMLInputElement>(null);
    const nameRef = useRef<HTMLInputElement>(null);
    const countRef = useRef<HTMLInputElement>(null);

    const draftIdentity =
        id ??
        (lockGroup ? initialGroupId : undefined) ??
        JSON.stringify([initialGroup, initialVariant, initialSuffix, initialCount, initialUnits]);
    const resetDraft = useEffectEvent(() => {
        const unitsResolved = initialUnits ?? DEFAULT_UNITS;
        const nameValue = resolveInitialName(initialVariant, initialCount, unitsResolved);
        formRef.current.setValues({
            group: initialGroupKey,
            name: nameValue,
            suffix: initialSuffix,
            count: initialCount,
            units: unitsResolved,
        });
        formRef.current.resetTouched();
        formRef.current.resetDirty();
        setSubmitting(false);
        setLoading(false);
        setBase(variantEdit({ suffix: initialSuffix, count: initialCount, units: initialUnits }));
        setSavedVariant(initialVariant);
        setObserved(false);
    });
    useEffect(() => {
        if (opened) {
            // eslint-disable-next-line react-hooks/set-state-in-effect -- Reset the form when its persisted identity opens.
            resetDraft();
        }
    }, [opened, draftIdentity]);

    useEffect(() => {
        if (opened && current && equal(base, variantEdit(current))) {
            // eslint-disable-next-line react-hooks/set-state-in-effect -- Remember that this edit had a live catalog record.
            setObserved(true);
        }
    }, [opened, current, base]);

    const groupValue = form.values.group;
    const nameValue = form.values.name;
    const countValue = form.values.count;
    const unitsValue = form.values.units;
    useEffect(() => {
        if (formRef.current.isTouched('name') || formRef.current.isTouched('group')) {
            formRef.current.validateField('name');
        }
        if (formRef.current.isTouched('count')) {
            formRef.current.validateField('count');
        }
    }, [groupValue, nameValue, countValue, unitsValue]);

    const nameHasValue = !!nameValue?.trim();
    const countHasValue = !!countValue;
    const showNameAsterisk = nameHasValue || !countHasValue;
    const showCountAsterisk = countHasValue || !nameHasValue;

    const updateVariant = useUpdateVariant();
    const renameVariant = useRenameVariant();
    const copyVariant = useCopyVariant();

    const [addingCategory, setAddingCategory] = useState(false);
    const handleAddCategoryOpen = useCallback(() => setAddingCategory(true), []);
    const handleAddCategoryClose = useCallback((newGroup?: string, newGroupId?: string) => {
        setAddingCategory(false);
        if (newGroup) {
            formRef.current.setFieldValue('group', newGroupId ?? newGroup);
        }
    }, []);

    const resolve =
        current && latest
            ? (keepEdits: boolean) => {
                  const values = {
                      ...latest,
                      count: latest.count,
                      group: current.groupId ?? current.group,
                      name: resolveInitialName(current.variant, latest.count, latest.units),
                  };
                  const draft = keepEdits ? mergeCatalogDraft(values, form.values, form.isDirty) : values;
                  form.setValues(draft);
                  form.resetDirty(values);
                  form.clearErrors();
                  setBase(latest);
                  setSavedVariant(current.variant);
                  nameRef.current?.focus();
              }
            : undefined;
    const handleSubmit = async (e: React.SubmitEvent) => {
        e.preventDefault();
        if (submitting || conflict) {
            return;
        }
        trackFaroEvent('form_submitted', { form: 'variant' });

        const validation = form.validate();
        if (validation.hasErrors) {
            for (const field of ['group', 'name', 'count', 'units', 'suffix'] as const) {
                if (validation.errors[field]) {
                    trackFaroEvent('form_validation_failed', { form: 'variant', field });
                }
            }
            if (validation.errors.group) {
                // istanbul ignore next - ref.current is always assigned in React Testing Library
                groupRef.current?.focus();
            } else if (validation.errors.name) {
                // istanbul ignore next - ref.current is always assigned in React Testing Library
                nameRef.current?.focus();
            } else if (validation.errors.count) {
                countRef.current?.focus();
            }
            return;
        }

        setSubmitting(true);
        // Delay the loader to avoid flashing it for fast operations. The submit button is
        // disabled immediately via `submitting`, so the request cannot be started twice.
        const loadingTimeout = setTimeout(() => {
            setLoading(true);
        }, 300);

        try {
            const values = form.values;
            const selectedGroup = groupsByKey.get(values.group);
            if (!selectedGroup && catalogIdSchema.safeParse(values.group).success) {
                throw new Error(SchemaError.ConcurrentEdit);
            }
            const group = selectedGroup?.group ?? (values.group === initialGroupId ? sourceGroup : values.group);
            const groupId = selectedGroup?.id ?? (values.group === initialGroupId ? initialGroupId : undefined);
            const sourceGroupId = current?.groupId ?? initialGroupId;
            const trimmedName = values.name.trim();
            const effectiveVariant =
                trimmedName ||
                deriveVariantKey(typeof values.count === 'number' ? values.count : undefined, values.units);
            const groupChanged = isEditing && values.group !== initialGroupKey;
            const variantRenamed = isEditing && effectiveVariant !== savedVariant && !groupChanged;
            const suffixChanged = values.suffix !== base.suffix;
            const countChanged = values.count !== base.count;
            const unitsChanged = values.units !== base.units;
            const nameChanged = trimmedName !== resolveInitialName(savedVariant, base.count, base.units);

            const update = {
                suffix: values.suffix,
                ...(typeof values.count === 'number' && values.count >= MIN_COUNT
                    ? { count: values.count, units: values.units }
                    : {}),
            };

            let savedId = groupChanged ? undefined : id;
            if (groupChanged) {
                await copyVariant(
                    {
                        group: sourceGroup,
                        variant: savedVariant,
                        ...(id && { id }),
                        ...(sourceGroupId && { groupId: sourceGroupId }),
                        targetGroup: group,
                        ...(groupId && { targetGroupId: groupId }),
                        targetVariant: effectiveVariant,
                        ...update,
                    },
                    base
                );
            } else if (variantRenamed) {
                await renameVariant(
                    {
                        group: sourceGroup,
                        variant: savedVariant,
                        ...(id && { id }),
                        ...(sourceGroupId && { groupId: sourceGroupId }),
                        targetVariant: effectiveVariant,
                        ...update,
                    },
                    base
                );
            } else if (!isEditing || suffixChanged || countChanged || unitsChanged || nameChanged) {
                const updatedId = await updateVariant(
                    { group, variant: effectiveVariant, ...(id && { id }), ...(groupId && { groupId }), ...update },
                    isEditing ? base : null
                );
                if (typeof updatedId === 'string') {
                    savedId = updatedId;
                }
            }
            trackFaroEvent('form_result', { form: 'variant', result: 'success' });
            if (savedId) {
                onClose(group, effectiveVariant, savedId);
            } else {
                onClose(group, effectiveVariant);
            }
        } catch (error) {
            if (getErrorMessage(error) === SchemaError.ConcurrentEdit) {
                setObserved(true);
            }
            trackFaroEvent('form_result', { form: 'variant', result: 'error' });
            form.setFieldError('name', getErrorMessage(error));
            // istanbul ignore next - ref.current is always assigned in React Testing Library
            nameRef.current?.focus();
        } finally {
            clearTimeout(loadingTimeout);
            setSubmitting(false);
            setLoading(false);
        }
    };

    const getButtonContent = () => {
        if (isCopying || (isEditing && form.values.group !== initialGroupKey)) {
            return {
                icon: <DuplicateIcon size={18} />,
                label: 'Duplicate',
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
                opened={!!opened}
                title={
                    <DialogIcon aria-label={_(isEditing ? 'Edit variant' : 'Add new variant')}>
                        <VariantsNavIcon />
                    </DialogIcon>
                }
                withCloseButton
                isDirty={() => formRef.current.isDirty()}
                onClose={() => onClose()}
                onExitTransitionEnd={onAfterClose}
                closeOnEscape={!loading && closeOnEscape}
                closeOnClickOutside={!loading && closeOnClickOutside}
                closeButtonProps={{ 'aria-label': _('Close') }}
            >
                {(handleClose) => (
                    <form onSubmit={handleSubmit}>
                        <Stack>
                            {conflict && (
                                <CatalogEditConflict resolve={resolve} dirty={form.isDirty()} disabled={submitting} />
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
                                disabled={loading || lockGroup}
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
                                label={_('Variant name')}
                                placeholder={_('Enter variant name')}
                                disabled={loading}
                                withAsterisk={showNameAsterisk}
                                {...form.getInputProps('name')}
                                onBlur={() => {
                                    form.getInputProps('name').onBlur();
                                    usage.field('name', form.isDirty('name'));
                                }}
                                error={typeof form.errors.name === 'string' ? _(form.errors.name) : form.errors.name}
                            />
                            <Group align="flex-start" grow>
                                <NumberInput
                                    ref={countRef}
                                    label={_('Amount')}
                                    placeholder={_('e.g. 500')}
                                    min={MIN_COUNT}
                                    disabled={loading}
                                    withAsterisk={showCountAsterisk}
                                    {...form.getInputProps('count')}
                                    onBlur={() => {
                                        form.getInputProps('count').onBlur();
                                        usage.field('count', form.isDirty('count'));
                                    }}
                                    error={
                                        typeof form.errors.count === 'string' ? _(form.errors.count) : form.errors.count
                                    }
                                />
                                <Select
                                    label={_('Units')}
                                    data={UNITS_OPTIONS}
                                    disabled={loading}
                                    withAlignedLabels
                                    checkIconPosition="left"
                                    searchable
                                    allowDeselect={false}
                                    {...form.getInputProps('units')}
                                    onBlur={() => {
                                        form.getInputProps('units').onBlur();
                                        usage.field('units', form.isDirty('units'));
                                    }}
                                />
                            </Group>
                            <TextInput
                                label={_('Suffix')}
                                placeholder={_('Enter suffix')}
                                disabled={loading}
                                {...form.getInputProps('suffix')}
                                onBlur={() => {
                                    form.getInputProps('suffix').onBlur();
                                    usage.field('suffix', form.isDirty('suffix'));
                                }}
                            />
                            <Group justify={isEditing && onDelete ? 'space-between' : 'flex-end'} mt="md" wrap="nowrap">
                                {isEditing && onDelete && (
                                    <IconButtonTooltip>
                                        <ActionIcon
                                            variant="outline"
                                            color="negative"
                                            size="lg"
                                            disabled={submitting || conflict}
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
                                        disabled={submitting || conflict}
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
