import { Button, Group } from '@mantine/core';
import { isEmpty } from 'lodash';
import React, { useCallback, useEffect, useState } from 'react';

import { ApplyIcon, CancelIcon, ReviewIcon } from '@icons';

import { ConfirmableModal } from '~/components/common/ConfirmableModal';
import { DialogIcon } from '~/components/common/DialogIcon';
import { Label } from '~/components/common/Label';
import { useDialogTracking } from '~/components/common/useUsageTracking';
import { ToolbarFilter } from '~/components/toolbar/ToolbarFilter';
import { CategoryRailLayout } from '~/features/filters/CategoryRailLayout';
import { useSortedGroups } from '~/features/groups/hooks/useSortedGroups';
import { useApplyReview } from '~/features/products/hooks/useApplyReview';
import { useGroupsWithReviewProducts } from '~/features/review/hooks/useGroupsWithReviewProducts';
import { reviewProductKey } from '~/features/review/reviewIdentity';
import { ReviewTable } from '~/features/review/ReviewTable';
import { useLabels } from '~/lib/hooks/useLabels';
import { trackFaroEvent } from '~/lib/observability/faro';
import type { ApplyReview } from '~/schema';
import { useProducts } from '~/store/products';

import './ReviewBox.css';

export interface ReviewBoxProps {
    opened?: boolean;
    onClose?: () => void;
    onAfterClose?: () => void;
}

export function ReviewBox({ opened = false, onClose, onAfterClose }: ReviewBoxProps) {
    useDialogTracking('review', opened);
    const _ = useLabels();
    const reviewGroups = useSortedGroups().filter((g) => g.review);
    const groupsWithReviewProducts = useGroupsWithReviewProducts();
    const products = useProducts();
    const applyReview = useApplyReview();

    const [selectedGroup, setSelectedGroup] = useState('');
    // A group only enters the changeset once the user has interacted with it; until then,
    // its products are left alone regardless of their (visually unchecked) checkbox state.
    const [touchedGroups, setTouchedGroups] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
    const [checkedKeys, setCheckedKeys] = useState<ReadonlySet<string>>(new Set());
    const selectedGroupLabel = reviewGroups.find(({ id, group }) => (id ?? group) === selectedGroup)?.group ?? '';
    const selectGroup = (label: string) =>
        setSelectedGroup(reviewGroups.find(({ group }) => group === label)?.id ?? label);

    useEffect(() => {
        if (opened) {
            // eslint-disable-next-line react-hooks/set-state-in-effect -- reset draft state when dialog opens
            setTouchedGroups(new Map());
            setCheckedKeys(new Set());
            setSelectedGroup('');
        }
    }, [opened]);

    const handleToggle = (key: string, checked: boolean) => {
        trackFaroEvent('checkbox_changed', { control: 'review_item', state: checked ? 'checked' : 'unchecked' });
        setTouchedGroups((prev) => {
            const keys = prev.get(selectedGroup);
            const initialKeys =
                keys ??
                products
                    .filter(
                        (product) => (product.groupId ?? product.group) === selectedGroup && !isEmpty(product.years)
                    )
                    .map(reviewProductKey);
            return new Map(prev).set(selectedGroup, new Set(initialKeys).add(key));
        });
        setCheckedKeys((prev) => {
            const next = new Set(prev);
            if (checked) {
                next.add(key);
            } else {
                next.delete(key);
            }
            return next;
        });
    };

    // Marks the current group as touched and sets all of its given keys to `checked` in one go
    const handleSelectAllInGroup = (keys: readonly string[], checked: boolean) => {
        trackFaroEvent('checkbox_changed', { control: 'review_all', state: checked ? 'checked' : 'unchecked' });
        setTouchedGroups((prev) => new Map(prev).set(selectedGroup, new Set(keys)));
        setCheckedKeys((prev) => {
            const next = new Set(prev);
            keys.forEach((key) => (checked ? next.add(key) : next.delete(key)));
            return next;
        });
    };

    // Returns the current group to the untouched state, removing it from the changeset
    const handleResetGroup = (keys: readonly string[]) => {
        setTouchedGroups((prev) => {
            const next = new Map(prev);
            next.delete(selectedGroup);
            return next;
        });
        setCheckedKeys((prev) => {
            const next = new Set(prev);
            keys.forEach((key) => next.delete(key));
            return next;
        });
    };

    const handleApply = useCallback(async () => {
        trackFaroEvent('form_submitted', { form: 'review' });
        const reviewGroupIds = new Set(reviewGroups.map((g) => g.id ?? g.group));
        const touchedProducts = new Set([...touchedGroups.values()].flatMap((keys) => [...keys]));
        const updates = products
            .filter(
                (p) =>
                    touchedProducts.has(reviewProductKey(p)) &&
                    reviewGroupIds.has(p.groupId ?? p.group) &&
                    !isEmpty(p.years)
            )
            .reduce<ApplyReview['updates'][number][]>((acc, p) => {
                const missing = !checkedKeys.has(reviewProductKey(p));
                if (missing !== !!p.missing) {
                    acc.push(p.id ? { productId: p.id, missing } : { group: p.group, name: p.name, missing });
                }
                return acc;
            }, []);
        try {
            await applyReview({ updates });
            trackFaroEvent('form_result', { form: 'review', result: 'success' });
        } catch (error) {
            trackFaroEvent('form_result', { form: 'review', result: 'error' });
            throw error;
        }
        onClose?.();
    }, [reviewGroups, products, touchedGroups, checkedKeys, applyReview, onClose]);

    return (
        <ConfirmableModal
            fullScreen
            opened={opened}
            withCloseButton
            isDirty={() => touchedGroups.size > 0}
            onClose={() => onClose?.()}
            onExitTransitionEnd={onAfterClose}
            title={
                <>
                    <DialogIcon>
                        <ReviewIcon />
                    </DialogIcon>
                    <Group className="ReviewBox-filter" gap="xs" wrap="nowrap">
                        <ToolbarFilter />
                    </Group>
                </>
            }
            closeButtonProps={{ 'aria-label': _('Close'), ms: 8 }}
            styles={{
                header: { flexShrink: 0 },
                content: { display: 'flex', flexDirection: 'column' },
                body: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', padding: 0 },
            }}
        >
            {(handleClose) => (
                <>
                    <div className="ReviewBox-scroll" style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto' }}>
                        <CategoryRailLayout
                            groups={reviewGroups}
                            selected={selectedGroupLabel}
                            onSelect={selectGroup}
                            groupsWithContent={groupsWithReviewProducts}
                            animateWithinScrollport
                            hideCategoryHeading
                        >
                            <ReviewTable
                                group={selectedGroupLabel}
                                groupId={selectedGroup}
                                touched={touchedGroups.has(selectedGroup)}
                                touchedKeys={touchedGroups.get(selectedGroup)}
                                checkedKeys={checkedKeys}
                                onToggle={handleToggle}
                                onSelectAll={handleSelectAllInGroup}
                                onReset={handleResetGroup}
                            />
                        </CategoryRailLayout>
                    </div>
                    <Group
                        className="ReviewBox-actions"
                        justify="flex-end"
                        style={{
                            flex: '0 0 auto',
                            borderTop: '1px solid var(--mantine-color-default-border)',
                        }}
                    >
                        <Button
                            variant="outline"
                            color="gray"
                            leftSection={<CancelIcon size={18} />}
                            onClick={handleClose}
                        >
                            <Label>Cancel</Label>
                        </Button>
                        <Button leftSection={<ApplyIcon size={18} />} onClick={handleApply}>
                            <Label>Apply</Label>
                        </Button>
                    </Group>
                </>
            )}
        </ConfirmableModal>
    );
}
