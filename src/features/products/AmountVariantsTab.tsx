import {
    Accordion,
    ActionIcon,
    Alert,
    Badge,
    Button,
    Checkbox,
    Flex,
    Group,
    Select,
    Stack,
    Text,
    type ComboboxItem,
} from '@mantine/core';
import React, {
    startTransition,
    useCallback,
    useDeferredValue,
    useEffect,
    useMemo,
    useRef,
    useState,
    ViewTransition,
    type RefObject,
} from 'react';

import {
    AddIcon,
    ApproxAmountIcon,
    CancelIcon,
    DatedIcon,
    ExpiredIcon,
    ExpiringSoonIcon,
    HomeIcon,
    MoveIcon,
    RedoIcon,
    SuspiciousIcon,
    UndoIcon,
    UpdateIcon,
} from '@icons';

import { addVariantAmount, getCombinedAmounts, getVariantAmount } from '~/common/utils/amounts';
import { formatDateOnly, getExpiryStatus, parseDateOnly } from '~/common/utils/expiry';
import { ChangeBadge } from '~/components/amounts/ChangeBadge';
import { VariantAvatar } from '~/components/amounts/VariantAvatar';
import { EXPIRY_INFIX, HOME_SUFFIX, SUSPICIOUS_SUFFIX } from '~/components/amounts/variantKeys';
import { VariantTitle } from '~/components/amounts/VariantTitle';
import { IconButtonTooltip } from '~/components/common/IconButtonTooltip';
import { Label } from '~/components/common/Label';
import { Thumbnail } from '~/components/common/Thumbnail';
import { useActiveContent } from '~/components/runtime/ActiveContentContext';
import { AmountExpanded, type VariantDelta } from '~/features/products/AmountExpanded';
import { useRedoProduct } from '~/features/products/hooks/useRedoProduct';
import { useSetAmounts } from '~/features/products/hooks/useSetAmounts';
import { useUndoProduct } from '~/features/products/hooks/useUndoProduct';
import { MoveVariantsBox } from '~/features/products/MoveVariantsBox';
import { useUpdatingProducts } from '~/features/products/UpdatingProductsContext';
import { VariantImagePicker } from '~/features/products/VariantImagePicker';
import { VariantBox } from '~/features/variants/VariantBox';
import { useLabels } from '~/lib/hooks/useLabels';
import { trackFaroEvent } from '~/lib/observability/faro';
import { getErrorMessage } from '~/lib/utils/errors';
import { prefersReducedMotion } from '~/lib/utils/motion';
import { SchemaError, variantUnits, type ProductAmounts, type VariantAmount } from '~/schema';
import { useProducts } from '~/store/products';
import { useGroupVariantComparator, useGroupVariantNames, useGroupVariants } from '~/store/variants';

import './AmountVariantsTab.css';

const ZERO_DELTA: VariantDelta = { updated: 0, consumed: 0, recycled: 0 };
const VARIANT_ID_PREFIX = ':id:';

function newVariantDraft(search: string) {
    const text = search.trim();
    const amount = /^\d+(?:[.,]\d+)?/.exec(text);
    if (!amount) {
        return { defaultName: text };
    }

    const count = Number(amount[0].replace(',', '.'));
    if (!Number.isFinite(count)) {
        return { defaultName: text };
    }

    const unit = text.slice(amount[0].length).trim().toLowerCase().split(/[.\s]/)[0];
    if (unit === 'ml' || unit === 'g') {
        return { count: count / 1000, units: unit === 'ml' ? 'l' : 'kg' } as const;
    }
    return { count, units: variantUnits.options.find((value) => value === unit) };
}

function variantKey({ variant, variantId }: Pick<VariantAmount, 'variant' | 'variantId'>): string {
    return variantId ? `${VARIANT_ID_PREFIX}${variantId}` : variant;
}

function keyStockRows(rows: readonly VariantAmount[]): VariantAmount[] {
    return rows.map((row) => ({ ...row, variant: variantKey(row) }));
}

// A row is plain, suspicious, home, or dated - mutually exclusive. `VariantAmount`'s type shape
// doesn't enforce this itself; toKey/fromKey simply never emit more than one suffix per row.
function toKey(variant: string, suspicious: boolean, home?: boolean, expiresAt?: number) {
    if (expiresAt) {
        return `${variant}${EXPIRY_INFIX}${expiresAt}`;
    }
    if (home) {
        return `${variant}${HOME_SUFFIX}`;
    }
    return suspicious ? `${variant}${SUSPICIOUS_SUFFIX}` : variant;
}

function fromKey(key: string): { variant: string; suspicious: boolean; home: boolean; expiresAt?: number } {
    const expiryIndex = key.indexOf(EXPIRY_INFIX);
    if (expiryIndex !== -1) {
        return {
            variant: key.slice(0, expiryIndex),
            suspicious: false,
            home: false,
            expiresAt: Number(key.slice(expiryIndex + EXPIRY_INFIX.length)),
        };
    }
    if (key.endsWith(HOME_SUFFIX)) {
        return { variant: key.slice(0, -HOME_SUFFIX.length), suspicious: false, home: true };
    }
    const suspicious = key.endsWith(SUSPICIOUS_SUFFIX);
    return { variant: suspicious ? key.slice(0, -SUSPICIOUS_SUFFIX.length) : key, suspicious, home: false };
}

function compareKeys(a: string, b: string, compareVariants: (x: string, y: string) => number): number {
    const ka = fromKey(a);
    const kb = fromKey(b);
    const variantOrder = compareVariants(ka.variant, kb.variant);
    if (variantOrder) {
        return variantOrder;
    }
    const rank = (k: { suspicious: boolean; home: boolean; expiresAt?: number }) =>
        k.expiresAt ? 2 : k.home || k.suspicious ? 1 : 0;
    const rankOrder = rank(ka) - rank(kb);
    if (rankOrder) {
        return rankOrder;
    }
    return (ka.expiresAt ?? 0) - (kb.expiresAt ?? 0);
}

interface AmountVariantsTabProps {
    onChangesUpdate?: (hasChanges: boolean) => void;
    onDirtyYearsUpdate?: (years: number[]) => void;
    onSubmittingUpdate?: (submitting: boolean) => void;
    onClose?: () => void;
    scrollContainerRef?: RefObject<HTMLElement | null>;
}

export function AmountVariantsTab({
    onChangesUpdate,
    onDirtyYearsUpdate,
    onSubmittingUpdate,
    onClose,
    scrollContainerRef,
}: AmountVariantsTabProps = {}) {
    const _ = useLabels();
    const listRef = useRef<HTMLDivElement>(null);
    const [active] = useActiveContent<ProductAmounts>();
    const [, setUpdating] = useUpdatingProducts();
    const updateProduct = useSetAmounts();
    const undoProduct = useUndoProduct();
    const redoProduct = useRedoProduct();
    const products = useProducts();
    const now = new Date().getTime();
    const [submitting, setSubmitting] = useState(false);
    const [loading, setLoading] = useState(false);

    const activeData = useDeferredValue(active?.data);
    const productId = activeData?.productId;
    const year = activeData?.year ?? 0;
    const amounts = activeData?.amounts;

    const activeProduct = useMemo(
        () =>
            activeData
                ? products.find((p) =>
                      productId ? p.id === productId : p.group === activeData.group && p.name === activeData.name
                  )
                : undefined,
        [activeData, productId, products]
    );
    const group = activeProduct?.group ?? activeData?.group ?? '';
    const name = activeProduct?.name ?? activeData?.name ?? '';

    const liveAmounts = useMemo(
        () =>
            activeProduct
                ? ((year
                      ? activeProduct.years?.find((y) => y.year === year)?.amounts
                      : getCombinedAmounts(activeProduct.years)) ?? [])
                : amounts,
        [activeProduct, year, amounts]
    );

    const undoCount = activeProduct?.updates?.filter((u) => u.years.some((y) => y.year === year)).length ?? 0;
    const redoCount = activeProduct?.undates?.filter((u) => u.years.some((y) => y.year === year)).length ?? 0;
    const canUndo = undoCount > 0;
    const canRedo = redoCount > 0;

    const allVariants = useGroupVariantNames(group);
    const catalogVariants = useGroupVariants(group);
    const compareVariantLabels = useGroupVariantComparator(group);
    const referencesByKey = useMemo(() => {
        const byKey = new Map<string, Pick<VariantAmount, 'variant' | 'variantId'>>();
        for (const { variant, variantId } of [...(amounts ?? []), ...(liveAmounts ?? [])]) {
            const reference = { variant, variantId };
            byKey.set(variantKey(reference), reference);
        }
        for (const { id, variant } of catalogVariants) {
            const reference = { variant, variantId: id };
            byKey.set(variantKey(reference), reference);
        }
        return byKey;
    }, [amounts, liveAmounts, catalogVariants]);
    const idsByLabel = useMemo(
        () => new Map(catalogVariants.map(({ variant, id }) => [variant, id])),
        [catalogVariants]
    );
    const resolveVariant = useCallback(
        (key: string) => {
            const variantId = key.startsWith(VARIANT_ID_PREFIX) ? key.slice(VARIANT_ID_PREFIX.length) : undefined;
            const variant = referencesByKey.get(key)?.variant ?? variantId ?? key;
            return { variant, ...(variantId ? { variantId } : {}) };
        },
        [referencesByKey]
    );
    const compareVariants = useCallback(
        (a: string, b: string) => compareVariantLabels(resolveVariant(a).variant, resolveVariant(b).variant),
        [compareVariantLabels, resolveVariant]
    );
    const keyedLiveAmounts = useMemo(() => keyStockRows(liveAmounts ?? []), [liveAmounts]);

    const presentKeys = useMemo(
        () =>
            keyedLiveAmounts
                .filter((a) => a.amount > 0)
                .map((a) => toKey(a.variant, !!a.suspicious, !!a.home, a.expiresAt))
                .toSorted((a, b) => compareKeys(a, b, compareVariants)),
        [keyedLiveAmounts, compareVariants]
    );

    const [extraKeys, setExtraKeys] = useState<string[]>([]);
    const [deltasByYear, setDeltasByYear] = useState<Record<number, Record<string, VariantDelta>>>({});
    const allDeltas = useMemo(() => deltasByYear[year] ?? {}, [deltasByYear, year]);
    const setAllDeltas = useCallback(
        (
            update:
                | Record<string, VariantDelta>
                | ((previous: Record<string, VariantDelta>) => Record<string, VariantDelta>)
        ) => {
            setDeltasByYear((previous) => ({
                ...previous,
                [year]: typeof update === 'function' ? update(previous[year] ?? {}) : update,
            }));
        },
        [year]
    );

    const visibleKeys = useMemo(() => {
        const combined = Array.from(new Set([...presentKeys, ...extraKeys, ...Object.keys(allDeltas)]));
        return combined
            .filter((k) => {
                const { variant, suspicious, home, expiresAt } = fromKey(k);
                return (
                    extraKeys.includes(k) ||
                    !!allDeltas[k] ||
                    getVariantAmount(keyedLiveAmounts, variant, suspicious, home, expiresAt) > 0
                );
            })
            .toSorted((a, b) => compareKeys(a, b, compareVariants));
    }, [compareVariants, extraKeys, presentKeys, keyedLiveAmounts, allDeltas]);

    const datedCountByVariant = useMemo(() => {
        const counts = new Map<string, number>();
        for (const key of visibleKeys) {
            const { variant, expiresAt } = fromKey(key);
            if (expiresAt) {
                counts.set(variant, (counts.get(variant) ?? 0) + 1);
            }
        }
        return counts;
    }, [visibleKeys]);

    const unusedVariants = useMemo(
        () =>
            allVariants
                .map((variant) => variantKey({ variant, variantId: idsByLabel.get(variant) }))
                .filter((key) => !visibleKeys.includes(key)),
        [allVariants, idsByLabel, visibleKeys]
    );

    const [expandedKey, setExpandedKey] = useState<string | null>(null);
    const [comment, setComment] = useState('');
    const [moving, setMoving] = useState(false);
    const [movingSelection, setMovingSelection] = useState<Record<string, VariantAmount>>({});

    useEffect(() => {
        const container = scrollContainerRef?.current ?? listRef.current;
        if (!expandedKey || !container) {
            return;
        }
        const scrollExpandedVariantIntoView = () => {
            const focused = document.activeElement;
            if (focused?.matches('input, textarea') && container.contains(focused)) {
                return;
            }
            const item = container.querySelector<HTMLElement>(`[data-amount-variant-row="${CSS.escape(expandedKey)}"]`);
            if (!item) {
                return;
            }
            const containerRect = container.getBoundingClientRect();
            const itemRect = item.getBoundingClientRect();
            const margin = 8;
            const footerHeight =
                container.querySelector<HTMLElement>('.amount-box-footer')?.getBoundingClientRect().height ?? 0;
            const availableHeight = containerRect.height - margin * 2 - footerHeight;
            const offset =
                itemRect.height > availableHeight || itemRect.top < containerRect.top + margin
                    ? itemRect.top - containerRect.top - margin
                    : Math.max(0, itemRect.bottom - (containerRect.bottom - footerHeight) + margin);
            if (offset && typeof container.scrollBy === 'function') {
                container.scrollBy({ top: offset, behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
            }
        };

        let frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(scrollExpandedVariantIntoView);
        });
        const timeout = window.setTimeout(scrollExpandedVariantIntoView, 250);
        return () => {
            cancelAnimationFrame(frame);
            window.clearTimeout(timeout);
        };
    }, [expandedKey, scrollContainerRef]);

    const [variantSearch, setVariantSearch] = useState('');
    const [variantDraft, setVariantDraft] = useState<ReturnType<typeof newVariantDraft> | null>(null);
    const handleAddVariantOpen = useCallback(() => setVariantDraft(newVariantDraft(variantSearch)), [variantSearch]);
    const handleAddVariantClose = useCallback(
        (_newGroup?: string, newVariant?: string, variantId?: string) => {
            setVariantDraft(null);
            if (newVariant) {
                setVariantSearch('');
                const key = variantKey({ variant: newVariant, variantId: variantId ?? idsByLabel.get(newVariant) });
                setExtraKeys((prev) => [...prev, key]);
                setExpandedKey(key);
            }
        },
        [idsByLabel, setExpandedKey, setVariantSearch]
    );
    const handleAddVariantAfterClose = useCallback(() => setVariantDraft(null), []);

    const handleSelectVariant = useCallback(
        (variant: string | null) => {
            if (!variant) {
                return;
            }
            setVariantSearch('');
            setExtraKeys((prev) => [...prev, variant]);
            setExpandedKey(variant);
        },
        [setExpandedKey, setVariantSearch]
    );

    // When nothing is entered yet and there's only one variant to pick from, there's no real
    // choice to make - select it right away instead of making the user open a single-item dropdown.
    // Guarded by a ref (not just the conditions below) so cancelling the auto-picked row doesn't
    // make it reappear immediately, since that would make Cancel look like it did nothing.
    const autoSelectedRef = useRef(false);
    useEffect(() => {
        if (!autoSelectedRef.current && visibleKeys.length === 0 && unusedVariants.length === 1) {
            autoSelectedRef.current = true;
            handleSelectVariant(unusedVariants[0]);
        }
    }, [visibleKeys.length, unusedVariants, handleSelectVariant]);

    // The triggering button is only rendered while !hasSuspicious/!hasHome (see isPlain checks
    // below), so `key` can never already be in extraKeys here.
    const handleAddSuspicious = useCallback(
        (variant: string) => {
            const key = toKey(variant, true);
            setExtraKeys((prev) => [...prev, key]);
            setExpandedKey(key);
        },
        [setExpandedKey]
    );

    const handleAddHome = useCallback(
        (variant: string) => {
            const key = toKey(variant, false, true);
            setExtraKeys((prev) => [...prev, key]);
            setExpandedKey(key);
        },
        [setExpandedKey]
    );

    const handlePickExpiry = useCallback(
        (variant: string, value: string | null) => {
            if (!value) {
                return;
            }
            const expiresAt = parseDateOnly(value);
            const key = toKey(variant, false, false, expiresAt);
            setExtraKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
            setExpandedKey(key);
        },
        [setExpandedKey]
    );

    const handleDeltaChange = useCallback(
        (type: keyof VariantDelta, value: number) => {
            setAllDeltas((prev) => ({
                ...prev,
                [expandedKey!]: { ...(prev[expandedKey!] ?? ZERO_DELTA), [type]: value },
            }));
        },
        [expandedKey, setAllDeltas]
    );

    const dirtyYears = useMemo(
        () =>
            Object.entries(deltasByYear)
                .filter(([, entries]) =>
                    Object.values(entries).some((d) => d.updated !== 0 || d.consumed !== 0 || d.recycled !== 0)
                )
                .map(([editYear]) => Number(editYear)),
        [deltasByYear]
    );
    const hasChanges = dirtyYears.length > 0;

    useEffect(() => {
        onChangesUpdate?.(hasChanges);
    }, [hasChanges, onChangesUpdate]);

    useEffect(() => {
        onDirtyYearsUpdate?.(dirtyYears);
    }, [dirtyYears, onDirtyYearsUpdate]);

    const handleCancel = useCallback(() => {
        setDeltasByYear({});
        setComment('');
        setExpandedKey(null);
        setExtraKeys([]);
    }, [setExpandedKey]);

    const prevYearRef = useRef(year);
    useEffect(() => {
        if (prevYearRef.current !== year) {
            prevYearRef.current = year;
            setExpandedKey(null);
            setExtraKeys([]);
            setMovingSelection({});
            setMoving(false);
        }
    }, [year]);

    const requests = useMemo(
        () =>
            Object.entries(deltasByYear)
                .map(([editYear, entries]) => {
                    const changes: VariantAmount[] = [];
                    for (const [key, deltas] of Object.entries(entries)) {
                        const { variant: keyVariant, suspicious, home, expiresAt } = fromKey(key);
                        const variant = resolveVariant(keyVariant);
                        const flags = {
                            ...variant,
                            ...(suspicious ? { suspicious } : {}),
                            ...(home ? { home } : {}),
                            ...(expiresAt ? { expiresAt } : {}),
                        };
                        if (deltas.updated !== 0) {
                            changes.push({ amount: deltas.updated, ...flags });
                        }
                        if (deltas.consumed !== 0) {
                            changes.push({ amount: deltas.consumed, recycled: false, ...flags });
                        }
                        if (deltas.recycled !== 0) {
                            changes.push({ amount: deltas.recycled, recycled: true, ...flags });
                        }
                    }
                    return {
                        group,
                        name,
                        ...(productId ? { productId } : {}),
                        year: Number(editYear),
                        amounts: changes,
                        comment: comment || undefined,
                    };
                })
                .filter((request) => request.amounts.length > 0),
        [deltasByYear, group, name, productId, comment, resolveVariant]
    );
    const insufficient =
        (!!productId && !activeProduct) ||
        requests.some((request) => {
            const current =
                request.year === year
                    ? keyedLiveAmounts
                    : activeProduct?.years?.find((entry) => entry.year === request.year)?.amounts;
            if (!current && !activeProduct) {
                return false;
            }
            const changes = keyStockRows(request.amounts);
            let balance = changes
                .filter(({ amount }) => amount > 0)
                .reduce(addVariantAmount, request.year === year ? (current ?? []) : keyStockRows(current ?? []));
            return changes.some((change) => {
                if (change.amount >= 0) {
                    return false;
                }
                const available = getVariantAmount(
                    balance,
                    change.variant,
                    change.suspicious,
                    change.home,
                    change.expiresAt
                );
                balance = addVariantAmount(balance, change);
                return available < -change.amount;
            });
        });
    const [stockConflict, setStockConflict] = useState(false);

    const handleUpdate = useCallback(async () => {
        if (insufficient || submitting) {
            return;
        }
        setStockConflict(false);
        if (activeData) {
            trackFaroEvent('form_submitted', { form: 'amount' });
            setSubmitting(true);
            onSubmittingUpdate?.(true);
            const loadingTimeout = setTimeout(() => setLoading(true), 300);
            setUpdating(activeData, true);
            try {
                await updateProduct(requests.length === 1 ? requests[0] : requests, true);
                trackFaroEvent('form_result', { form: 'amount', result: 'success' });
                setDeltasByYear({});
                setComment('');
                setExpandedKey(null);
                setExtraKeys([]);
                onClose?.();
            } catch (error) {
                trackFaroEvent('form_result', { form: 'amount', result: 'error' });
                if (getErrorMessage(error) === SchemaError.ConcurrentEdit) {
                    setStockConflict(true);
                } else {
                    throw error;
                }
            } finally {
                clearTimeout(loadingTimeout);
                setUpdating(activeData, false);
                setSubmitting(false);
                onSubmittingUpdate?.(false);
                setLoading(false);
            }
        }
    }, [
        requests,
        insufficient,
        submitting,
        activeData,
        setUpdating,
        updateProduct,
        setExpandedKey,
        onClose,
        onSubmittingUpdate,
    ]);

    // Only ever wired to onClick while canUndo/canRedo is true, which itself requires activeData
    // (see activeProduct above) - so activeData is always defined here.
    const handleUndo = useCallback(async (): Promise<void> => {
        setAllDeltas({});
        setExpandedKey(null);
        setUpdating(activeData!, true);
        await undoProduct({ group, name, year, ...(productId ? { productId } : {}) }).finally(() =>
            setUpdating(activeData!, false)
        );
    }, [activeData, group, name, productId, year, setUpdating, undoProduct, setExpandedKey, setAllDeltas]);

    const handleRedo = useCallback(async (): Promise<void> => {
        setAllDeltas({});
        setExpandedKey(null);
        setUpdating(activeData!, true);
        await redoProduct({ group, name, year, ...(productId ? { productId } : {}) }).finally(() =>
            setUpdating(activeData!, false)
        );
    }, [activeData, group, name, productId, year, setUpdating, redoProduct, setExpandedKey, setAllDeltas]);

    const handleMoveStart = useCallback(() => {
        startTransition(() => {
            setExpandedKey(null);
            setMovingSelection({});
            setMoving(true);
        });
    }, [setExpandedKey]);
    const handleMoveCancel = useCallback(() => {
        startTransition(() => {
            setMovingSelection({});
            setMoving(false);
        });
    }, []);
    const handleMoveToggle = useCallback(
        (key: string) => {
            trackFaroEvent('checkbox_changed', {
                control: 'selection',
                state: !!movingSelection[key] ? 'unchecked' : 'checked',
            });
            const { variant, suspicious, home, expiresAt } = fromKey(key);
            const amount = getVariantAmount(keyedLiveAmounts, variant, suspicious, home, expiresAt);
            setMovingSelection((current) => {
                if (current[key]) {
                    const { [key]: _removed, ...remaining } = current;
                    return remaining;
                }
                return {
                    ...current,
                    [key]: {
                        ...resolveVariant(variant),
                        amount,
                        ...(suspicious ? { suspicious } : {}),
                        ...(home ? { home } : {}),
                        ...(expiresAt ? { expiresAt } : {}),
                    },
                };
            });
        },
        [keyedLiveAmounts, movingSelection, resolveVariant]
    );
    const handleExpandChange = useCallback((key: string | null) => {
        // Accordion animates its height itself. A view transition would also snapshot
        // the rows while automatic scrolling moves them, causing jumps and unclipped overlays.
        setExpandedKey(key);
    }, []);
    const handleMoved = useCallback(() => {
        startTransition(() => {
            setMovingSelection({});
            setMoving(false);
        });
    }, []);
    const movingAmounts = Object.values(movingSelection);
    const moveUnavailable = movingAmounts.some(
        (row) =>
            getVariantAmount(keyedLiveAmounts, variantKey(row), row.suspicious, row.home, row.expiresAt) < row.amount
    );

    const actions = moving ? null : (canUndo || canRedo) && !expandedKey && !hasChanges ? (
        <Flex className="amount-box-actions" justify="center" gap="xs">
            <Button
                variant="default"
                size="sm"
                leftSection={<UndoIcon size={16} />}
                rightSection={
                    undoCount > 0 ? (
                        <Badge size="sm" variant="filled" circle>
                            {undoCount}
                        </Badge>
                    ) : undefined
                }
                onClick={handleUndo}
                disabled={!canUndo}
            >
                <Label>Undo</Label>
            </Button>
            <Button
                variant="default"
                size="sm"
                leftSection={<RedoIcon size={16} />}
                rightSection={
                    redoCount > 0 ? (
                        <Badge size="sm" variant="filled" circle>
                            {redoCount}
                        </Badge>
                    ) : undefined
                }
                onClick={handleRedo}
                disabled={!canRedo}
            >
                <Label>Redo</Label>
            </Button>
            <IconButtonTooltip>
                <ActionIcon variant="default" size="lg" onClick={handleMoveStart} aria-label={_('Move variants')}>
                    <MoveIcon size={16} />
                </ActionIcon>
            </IconButtonTooltip>
        </Flex>
    ) : expandedKey || hasChanges ? (
        <Group className="amount-box-actions" justify="center" gap="xs">
            <Button variant="default" size="sm" leftSection={<CancelIcon size={16} />} onClick={handleCancel}>
                <Label>Cancel</Label>
            </Button>
            <Button
                size="sm"
                leftSection={<UpdateIcon size={16} />}
                onClick={handleUpdate}
                disabled={!hasChanges || submitting || insufficient}
                loading={loading}
            >
                <Label>Update</Label>
            </Button>
        </Group>
    ) : !expandedKey && !hasChanges && visibleKeys.length ? (
        <Flex className="amount-box-actions" justify="center">
            <IconButtonTooltip>
                <ActionIcon variant="default" size="lg" onClick={handleMoveStart} aria-label={_('Move variants')}>
                    <MoveIcon size={16} />
                </ActionIcon>
            </IconButtonTooltip>
        </Flex>
    ) : null;

    return (
        <>
            <Stack className="amount-variants-tab" gap="sm">
                {hasChanges && (insufficient || stockConflict) && (
                    <Alert color="yellow" role="alert">
                        <Label>
                            {insufficient
                                ? 'There is less stock available now. Adjust the quantities to save your changes.'
                                : SchemaError.ConcurrentEdit}
                        </Label>
                    </Alert>
                )}
                <div className="amount-variants-list" ref={listRef}>
                    <Accordion
                        value={moving ? null : expandedKey}
                        onChange={moving ? (key) => key && handleMoveToggle(key) : handleExpandChange}
                        variant="default"
                        chevron={null}
                    >
                        {visibleKeys.map((key) => {
                            const { variant: keyVariant, suspicious, home, expiresAt } = fromKey(key);
                            const { variant, variantId } = resolveVariant(keyVariant);
                            const variantDelta = allDeltas[key] ?? ZERO_DELTA;
                            const totalDelta = variantDelta.updated + variantDelta.consumed + variantDelta.recycled;
                            const totalChanges =
                                !!variantDelta.updated || !!variantDelta.consumed || !!variantDelta.recycled;
                            const baseAmount = getVariantAmount(
                                keyedLiveAmounts,
                                keyVariant,
                                suspicious,
                                home,
                                expiresAt
                            );
                            const displayAmount = baseAmount + totalDelta;
                            const hasSuspicious = visibleKeys.includes(toKey(keyVariant, true));
                            const hasHome = visibleKeys.includes(toKey(keyVariant, false, true));
                            const variantImage = activeProduct?.variantImages?.[variant];
                            const expiryStatus = expiresAt
                                ? getExpiryStatus(expiresAt, now, activeProduct?.expiryToleranceDays)
                                : undefined;
                            // Suspicious/home/expiry may only be added from the plain row.
                            const isPlain = !suspicious && !home && !expiresAt;
                            const ExpiryRowIcon =
                                expiryStatus === 'expired'
                                    ? ExpiredIcon
                                    : expiryStatus === 'soon'
                                      ? ExpiringSoonIcon
                                      : DatedIcon;
                            const datedCount = datedCountByVariant.get(keyVariant) ?? 0;

                            return (
                                <ViewTransition update="amount-variant-update" default="none" key={key}>
                                    <Accordion.Item
                                        value={key}
                                        data-amount-variant-key={toKey(variant, suspicious, home, expiresAt)}
                                        data-amount-variant-row={key}
                                        data-suspicious={suspicious || undefined}
                                        data-home={home || undefined}
                                        data-expires={expiryStatus || undefined}
                                    >
                                        <Accordion.Control>
                                            <Group justify="space-between">
                                                <Group gap={moving ? 8 : 4}>
                                                    {moving && (
                                                        <ViewTransition
                                                            enter="move-checkbox-enter"
                                                            exit="move-checkbox-exit"
                                                            default="none"
                                                        >
                                                            <Checkbox
                                                                checked={!!movingSelection[key]}
                                                                onChange={() => handleMoveToggle(key)}
                                                                onClick={(event) => event.stopPropagation()}
                                                                aria-label={_('Select variant')}
                                                            />
                                                        </ViewTransition>
                                                    )}
                                                    {variantImage && (
                                                        <Thumbnail
                                                            src={variantImage}
                                                            alt=""
                                                            fallback={variant.trim().charAt(0).toUpperCase()}
                                                            radius="sm"
                                                            size={20}
                                                        />
                                                    )}
                                                    {suspicious && <SuspiciousIcon size={14} />}
                                                    {home && <HomeIcon size={14} />}
                                                    {expiresAt && <ExpiryRowIcon size={14} />}
                                                    <Text fz="md" fw={500}>
                                                        <VariantTitle group={group} variant={variant} />
                                                    </Text>
                                                    {expiresAt && (
                                                        <Text size="xs" data-expiry-date>
                                                            {formatDateOnly(expiresAt)}
                                                        </Text>
                                                    )}
                                                    {isPlain && datedCount > 0 && (
                                                        <Badge size="xs" variant="light" color="gray">
                                                            +{datedCount}
                                                        </Badge>
                                                    )}
                                                </Group>
                                                <Group gap="xs">
                                                    <Text fz="md" component="span">
                                                        {home && (
                                                            <ApproxAmountIcon
                                                                size={12}
                                                                style={{ verticalAlign: 'middle' }}
                                                            />
                                                        )}
                                                        {displayAmount}
                                                    </Text>
                                                    <ChangeBadge change={totalDelta || totalChanges} />
                                                </Group>
                                            </Group>
                                        </Accordion.Control>
                                        <Accordion.Panel>
                                            <AmountExpanded
                                                delta={variantDelta}
                                                baseAmount={baseAmount}
                                                comment={comment}
                                                onChange={handleDeltaChange}
                                                onCommentChange={setComment}
                                                onAddSuspicious={
                                                    isPlain && !hasSuspicious
                                                        ? () => handleAddSuspicious(keyVariant)
                                                        : undefined
                                                }
                                                onAddHome={
                                                    isPlain && !hasHome ? () => handleAddHome(keyVariant) : undefined
                                                }
                                                onAddExpiry={
                                                    isPlain ? (value) => handlePickExpiry(keyVariant, value) : undefined
                                                }
                                            >
                                                <VariantImagePicker
                                                    group={group}
                                                    name={name}
                                                    productId={productId}
                                                    variant={variant}
                                                    variantId={variantId}
                                                    image={variantImage}
                                                />
                                            </AmountExpanded>
                                        </Accordion.Panel>
                                    </Accordion.Item>
                                </ViewTransition>
                            );
                        })}
                    </Accordion>
                </div>

                <div className="amount-box-footer">
                    {moving ? (
                        <MoveVariantsBox
                            group={group}
                            name={name}
                            productId={productId}
                            year={year}
                            amounts={movingAmounts}
                            stockChanged={moveUnavailable}
                            onCancel={handleMoveCancel}
                            onMoved={handleMoved}
                        />
                    ) : (
                        <Select
                            placeholder={_('Select variant')}
                            searchValue={variantSearch}
                            onSearchChange={(search) => {
                                // Moving focus to the creation dialog clears Mantine's search on blur.
                                if (!variantDraft) {
                                    setVariantSearch(search);
                                }
                            }}
                            filter={({ options, search }) => {
                                const query = search.trim().toLowerCase();
                                return options.filter(
                                    (option) =>
                                        'value' in option &&
                                        (option.value === '' || option.label.toLowerCase().includes(query))
                                );
                            }}
                            data={[
                                ...unusedVariants.map((key) => ({ value: key, label: resolveVariant(key).variant })),
                                { value: '', label: _('New variant') },
                            ]}
                            value={null}
                            onChange={(v) => (v === '' ? handleAddVariantOpen() : handleSelectVariant(v))}
                            renderOption={({ option }: { option: ComboboxItem }) =>
                                option.value === '' ? (
                                    <Group gap="xs" data-separator={!!unusedVariants.length}>
                                        <AddIcon size={14} />
                                        {option.label}
                                    </Group>
                                ) : (
                                    <Group gap={6} wrap="nowrap">
                                        <VariantAvatar group={group} variant={option.label} />
                                        <Text>
                                            <VariantTitle group={group} variant={option.label} />
                                        </Text>
                                    </Group>
                                )
                            }
                            searchable
                            floatingHeight="viewport"
                            scrollAreaProps={{ mah: 'min(75dvh, var(--combobox-floating-options-max-height))' }}
                            comboboxProps={{ position: 'top', middlewares: { flip: false } }}
                            size="sm"
                            clearable={false}
                        />
                    )}
                    {actions}
                </div>
            </Stack>

            <VariantBox
                opened={variantDraft !== null}
                {...variantDraft}
                group={group}
                groupId={activeProduct?.groupId}
                lockGroup
                onClose={handleAddVariantClose}
                onAfterClose={handleAddVariantAfterClose}
            />
        </>
    );
}
