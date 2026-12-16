import { ActionIcon, Button, Checkbox, Group, Stack, TextInput } from '@mantine/core';
import { schemaResolver, useForm } from '@mantine/form';
import equal from 'fast-deep-equal';
import type React from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { AddIcon, AnnualIcon, CancelIcon, CategoriesNavIcon, DeleteIcon, ReviewIcon, UpdateIcon } from '@icons';

import { CatalogEditConflict } from '~/components/common/CatalogEditConflict';
import { ConfirmableModal } from '~/components/common/ConfirmableModal';
import { DialogIcon } from '~/components/common/DialogIcon';
import { IconButtonTooltip } from '~/components/common/IconButtonTooltip';
import { Label } from '~/components/common/Label';
import { useDialogTracking, useFormTracking } from '~/components/common/useUsageTracking';
import { ImageDropzone } from '~/components/images/ImageDropzone';
import { useStagedImage } from '~/components/images/useStagedImage';
import { useRenameGroup } from '~/features/groups/hooks/useRenameGroup';
import { useUpdateGroup } from '~/features/groups/hooks/useUpdateGroup';
import { useLabels } from '~/lib/hooks/useLabels';
import { trackFaroEvent } from '~/lib/observability/faro';
import { getErrorMessage } from '~/lib/utils/errors';
import { mergeCatalogDraft } from '~/lib/utils/mergeCatalogDraft';
import { equals } from '~/lib/utils/names';
import { SchemaError, updateGroupSchema, type GroupIdentity } from '~/schema';
import { groupEdit } from '~/schema/catalogEdits';
import { useGroups } from '~/store/groups';

interface GroupBoxProps {
    opened?: boolean;
    group?: string;
    id?: string;
    annual?: boolean;
    review?: boolean;
    image?: string;
    onClose: (group?: string, groupId?: string) => void;
    onAfterClose?: () => void;
    onDelete?: () => void;
    closeOnEscape?: boolean;
    closeOnClickOutside?: boolean;
}

export function GroupBox({
    group: initialGroup = '',
    id,
    annual: initialAnnual = true,
    review: initialReview = false,
    image: initialImage = '',
    opened,
    onClose,
    onAfterClose,
    onDelete,
    closeOnEscape = true,
    closeOnClickOutside = true,
}: GroupBoxProps) {
    const isEditing = !!initialGroup;

    useDialogTracking('group', !!opened);
    const _ = useLabels();
    const groups = useGroups();

    const [savedGroup, setSavedGroup] = useState(initialGroup);
    const [savedId, setSavedId] = useState(id);
    const [base, setBase] = useState(() =>
        groupEdit({ annual: initialAnnual, review: initialReview, image: initialImage })
    );
    const [observed, setObserved] = useState(false);
    const current = groups.find((group) => (savedId ? group.id === savedId : group.group === savedGroup));
    const latest = current ? groupEdit(current) : undefined;
    const conflict = isEditing && observed && (!latest || current?.group !== savedGroup || !equal(base, latest));
    const form = useForm({
        initialValues: {
            group: initialGroup,
            annual: initialAnnual,
            review: initialReview,
            image: initialImage,
        },
        validate: schemaResolver(
            updateGroupSchema.refine(
                ({ group }: GroupIdentity) => group === savedGroup || groups.every((g) => !equals(group, g.group)),
                { path: ['group'], error: SchemaError.CategoryAlreadyExists }
            ),
            { sync: true }
        ),
    });

    const usage = useFormTracking('group', !!opened);
    const formRef = useRef(form);
    useLayoutEffect(() => {
        formRef.current = form;
    });

    const [submitting, setSubmitting] = useState(false);
    const [loading, setLoading] = useState(false);

    const inputRef = useRef<HTMLInputElement>(null);

    // Reset the form when the modal opens; Mantine focuses the marked name input.
    useEffect(() => {
        if (opened) {
            // eslint-disable-next-line react-hooks/set-state-in-effect -- Reset persisted identity when the modal opens.
            setSavedGroup(initialGroup);
            setSavedId(id);
            setBase(groupEdit({ annual: initialAnnual, review: initialReview, image: initialImage }));
            setObserved(false);
            formRef.current.setValues({
                group: initialGroup,
                annual: initialAnnual,
                review: initialReview,
                image: initialImage,
            });
            formRef.current.resetTouched();
            formRef.current.resetDirty();

            setSubmitting(false);
            setLoading(false);
        }
    }, [opened, id, initialGroup, initialAnnual, initialReview, initialImage]);

    useEffect(() => {
        if (opened && current && equal(base, groupEdit(current))) {
            // eslint-disable-next-line react-hooks/set-state-in-effect -- Remember that this edit had a live catalog record.
            setObserved(true);
        }
    }, [opened, current, base]);

    const stagedImage = useStagedImage(!!opened, (image) => {
        formRef.current.setFieldValue('image', image);
        formRef.current.clearFieldError('image');
    });
    // Revalidate when group name changes to show duplicate errors in real-time
    const groupValue = form.values.group;
    useEffect(() => {
        if (formRef.current.isTouched('group')) {
            formRef.current.validateField('group');
        }
    }, [groupValue]);

    const updateGroup = useUpdateGroup();
    const renameGroup = useRenameGroup();
    const resolve =
        current && latest
            ? (keepEdits: boolean) => {
                  const values = { ...latest, group: current.group };
                  const draft = keepEdits ? mergeCatalogDraft(values, form.values, form.isDirty) : values;
                  form.setValues(draft);
                  form.resetDirty(values);
                  form.clearErrors();
                  setBase(latest);
                  setSavedGroup(current.group);
                  inputRef.current?.focus();
              }
            : undefined;
    const handleSubmit = async (e: React.SubmitEvent) => {
        e.preventDefault();
        if (stagedImage.busy || submitting || conflict) {
            return;
        }
        trackFaroEvent('form_submitted', { form: 'group' });

        const validation = form.validate();
        if (validation.hasErrors) {
            for (const field of ['group', 'annual', 'review', 'image'] as const) {
                if (validation.errors[field]) {
                    trackFaroEvent('form_validation_failed', { form: 'group', field });
                }
            }
            // Focus first invalid field
            // istanbul ignore next - ref.current is always assigned in React Testing Library
            inputRef.current?.focus();
            return;
        }

        setSubmitting(true);
        // Delay the loader to avoid flashing it for fast operations. The submit button is
        // disabled immediately via `submitting`, so the request cannot be started twice.
        const loadingTimeout = setTimeout(() => {
            setLoading(true);
        }, 300);

        try {
            const values = { ...form.values, ...updateGroupSchema.parse(form.values), ...(savedId && { id: savedId }) };
            let groupId = savedId;
            if (savedGroup && values.group !== savedGroup) {
                await renameGroup({ ...values, group: savedGroup, targetGroup: values.group }, undefined, base);
            } else {
                const updatedId = await updateGroup(values, undefined, savedGroup ? base : null);
                if (typeof updatedId === 'string') {
                    groupId = updatedId;
                }
            }
            trackFaroEvent('form_result', { form: 'group', result: 'success' });
            if (groupId) {
                onClose(values.group, groupId);
            } else {
                onClose(values.group);
            }
        } catch (error) {
            trackFaroEvent('form_result', { form: 'group', result: 'error' });
            if (getErrorMessage(error) === SchemaError.ImageUnavailable) {
                setSavedGroup(form.values.group.trim());
                if (error instanceof Error && 'id' in error && typeof error.id === 'string') {
                    setSavedId(error.id);
                }
                setBase({ ...groupEdit(form.values), image: base.image });
                setObserved(false);
                form.setFieldError('image', getErrorMessage(error));
            } else {
                if (getErrorMessage(error) === SchemaError.ConcurrentEdit) {
                    setObserved(true);
                }
                form.setFieldError('group', getErrorMessage(error));
            }
            // istanbul ignore next - ref.current is always assigned in React Testing Library
            inputRef.current?.focus();
        } finally {
            clearTimeout(loadingTimeout);
            setSubmitting(false);
            setLoading(false);
        }
    };

    return (
        <ConfirmableModal
            centered
            opened={!!opened}
            title={
                <DialogIcon aria-label={_(isEditing ? 'Edit category' : 'Add new category')}>
                    <CategoriesNavIcon />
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
                            <CatalogEditConflict
                                resolve={resolve}
                                dirty={form.isDirty()}
                                disabled={submitting || stagedImage.busy}
                            />
                        )}
                        <TextInput
                            ref={inputRef}
                            data-autofocus
                            label={_('Category name')}
                            placeholder={_('Enter category name')}
                            withAsterisk
                            disabled={loading}
                            {...form.getInputProps('group')}
                            onBlur={() => {
                                form.getInputProps('group').onBlur();
                                usage.field('group', form.isDirty('group'));
                            }}
                            error={typeof form.errors.group === 'string' ? _(form.errors.group) : form.errors.group}
                        />
                        <Checkbox
                            variant="outline"
                            label={
                                <Group gap="xs">
                                    <AnnualIcon size={18} />
                                    <Label>Annual</Label>
                                </Group>
                            }
                            disabled={loading}
                            {...form.getInputProps('annual', { type: 'checkbox' })}
                            onBlur={() => {
                                form.getInputProps('annual').onBlur();
                                usage.field('annual', form.isDirty('annual'));
                            }}
                            onChange={(event) => {
                                form.getInputProps('annual', { type: 'checkbox' }).onChange(event);
                                trackFaroEvent('checkbox_changed', {
                                    control: 'category_annual',
                                    state: event.currentTarget.checked ? 'checked' : 'unchecked',
                                });
                            }}
                        />
                        <Checkbox
                            variant="outline"
                            label={
                                <Group gap="xs">
                                    <ReviewIcon size={18} />
                                    <Label>Review</Label>
                                </Group>
                            }
                            disabled={loading}
                            {...form.getInputProps('review', { type: 'checkbox' })}
                            onBlur={() => {
                                form.getInputProps('review').onBlur();
                                usage.field('review', form.isDirty('review'));
                            }}
                            onChange={(event) => {
                                form.getInputProps('review', { type: 'checkbox' }).onChange(event);
                                trackFaroEvent('checkbox_changed', {
                                    control: 'category_review',
                                    state: event.currentTarget.checked ? 'checked' : 'unchecked',
                                });
                            }}
                        />
                        <ImageDropzone
                            key={opened ? 'open' : 'closed'}
                            image={
                                stagedImage.progress !== undefined || form.values.image.startsWith('upload:')
                                    ? stagedImage.preview
                                    : form.values.image
                            }
                            label={_('Category image')}
                            onDrop={stagedImage.drop}
                            onRemove={stagedImage.remove}
                            disabled={loading}
                            progress={stagedImage.progress}
                            onBusyChange={stagedImage.setReading}
                            error={typeof form.errors.image === 'string' ? _(form.errors.image) : form.errors.image}
                        />
                        <Group justify={isEditing && onDelete ? 'space-between' : 'flex-end'} mt="md" wrap="nowrap">
                            {isEditing && onDelete && (
                                <IconButtonTooltip>
                                    <ActionIcon
                                        variant="outline"
                                        color="negative"
                                        size="lg"
                                        onClick={onDelete}
                                        disabled={conflict || submitting}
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
                                    leftSection={isEditing ? <UpdateIcon size={18} /> : <AddIcon size={18} />}
                                    {...(!isEditing ? { color: 'positive', 'data-color': 'positive' } : {})}
                                >
                                    <Label>{isEditing ? 'Update' : 'Add'}</Label>
                                </Button>
                            </Group>
                        </Group>
                    </Stack>
                </form>
            )}
        </ConfirmableModal>
    );
}
