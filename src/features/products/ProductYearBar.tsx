import { ActionIcon, Group, Menu, SegmentedControl, Stack } from '@mantine/core';
import type React from 'react';
import { startTransition, useCallback, useMemo } from 'react';

import { HistoryTabIcon, PencilIcon, RecycledIcon } from '@icons';

import { matchesProduct } from '~/common/catalog';
import { getCombinedAmounts } from '~/common/utils/amounts';
import { getCurrentConsumptionYear, RECENT_CONSUMPTION_YEARS } from '~/common/utils/consumptionYear';
import { AnnotatedTotalAmounts } from '~/components/amounts/AnnotatedTotalAmounts';
import { IconButtonTooltip } from '~/components/common/IconButtonTooltip';
import { useActiveContent } from '~/components/runtime/ActiveContentContext';
import { useSetProductRemoving } from '~/features/products/hooks/useSetProductRemoving';
import { SummaryAmounts } from '~/features/products/SummaryAmounts';
import { useUpdatingProducts } from '~/features/products/UpdatingProductsContext';
import { useLabels } from '~/lib/hooks/useLabels';
import type { ProductAmounts, RemovingYearAmounts } from '~/schema';
import { useGroups } from '~/store/groups';
import { useProducts } from '~/store/products';
import { useSummary } from '~/store/summary';

import './ProductYearBar.css';

export interface ProductYearBarProps {
    disabled?: boolean;
    leadingAction?: React.ReactNode;
    dirtyYears?: readonly number[];
    onHistoryYearChange?: () => void;
}

export const OLD_YEARS_THRESHOLD = 4;

export function isPreferred(year: number, years: readonly RemovingYearAmounts[]): boolean {
    const thisYear = new Date().getFullYear() % 100;
    let maxOlderYear = -1;
    let hasThisYear = false;
    for (const y of years) {
        if (!y.amounts?.length || y.removing) {
            continue;
        }
        if (y.year < thisYear && y.year > maxOlderYear) {
            maxOlderYear = y.year;
        }
        if (y.year === thisYear) {
            hasThisYear = true;
        }
    }
    return maxOlderYear !== -1 ? year === maxOlderYear : year === thisYear && hasThisYear;
}

// Shared between the Quantities and History tabs (rendered once, above both, in AmountBox) so
// the year context - which year is selected, which are archived/current, which are marked for
// removal - stays visible and controllable no matter which tab is open. Reads/writes the same
// active content the two tabs already key off of, rather than owning its own state.
export function ProductYearBar({
    disabled = false,
    dirtyYears = [],
    onHistoryYearChange,
    leadingAction,
}: ProductYearBarProps) {
    const _ = useLabels();
    const [active, setActive] = useActiveContent<ProductAmounts>();
    const [, setUpdating] = useUpdatingProducts();
    const setProductRemoving = useSetProductRemoving();
    const products = useProducts();
    const groups = useGroups();
    const thisYear = new Date().getFullYear() % 100;

    const activeData = active?.data;
    const productId = activeData?.productId;
    const year = activeData?.year ?? 0;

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

    const summary = useSummary().find((item) => matchesProduct(item, { group, name, productId }));
    const currentConsumptionYear = getCurrentConsumptionYear();
    const summaryAmounts = year ? summary?.years?.find((entry) => entry.year === year)?.amounts : undefined;
    const consumptionYears = useMemo(
        () =>
            (summary?.years ?? [])
                .filter(({ amounts }) => amounts.some(({ amount, recycled }) => recycled != null && amount > 0))
                .map((entry) => entry.year),
        [summary?.years]
    );
    const recentConsumptionYears = useMemo(
        () =>
            consumptionYears.filter(
                (period) =>
                    period <= currentConsumptionYear && period > currentConsumptionYear - RECENT_CONSUMPTION_YEARS
            ),
        [consumptionYears, currentConsumptionYear]
    );

    const isAnnual = groups.find((g) => g.group === group)?.annual;

    // thisYear and the currently active year are always included, even if neither has an entry
    // yet, so switching to a brand new year (or back to one just left) is possible.
    const yearOptions = useMemo(() => {
        const set = new Set([
            ...(activeProduct?.years?.map((y) => y.year) ?? []),
            ...recentConsumptionYears,
            ...dirtyYears,
            thisYear,
            year,
        ]);
        return Array.from(set).toSorted((a, b) => b - a);
    }, [activeProduct, recentConsumptionYears, dirtyYears, thisYear, year]);

    // The product list includes compact update/undo metadata specifically so archived history
    // years can be discovered without loading each year's history. Keep them in a menu rather
    // than expanding the always-visible year control with a potentially long archive.
    const historyOnlyYears = useMemo(() => {
        const visibleYears = new Set(yearOptions);
        return Array.from(new Set([...(activeProduct?.historyYears ?? []), ...consumptionYears]))
            .filter((historyYear) => historyYear > 0 && !visibleYears.has(historyYear))
            .toSorted((a, b) => b - a);
    }, [activeProduct, consumptionYears, yearOptions]);

    const liveAmounts = useMemo(
        () =>
            activeProduct
                ? ((year
                      ? activeProduct.years?.find((y) => y.year === year)?.amounts
                      : getCombinedAmounts(activeProduct.years)) ?? [])
                : (activeData?.amounts ?? []),
        [activeProduct, year, activeData]
    );

    const removingYear = !!activeProduct?.years?.find((y) => y.year === year)?.removing;

    const handleYearChange = useCallback(
        (newYear: number) => {
            if (!activeData) {
                return;
            }
            startTransition(() => setActive({ action: 'values', data: { ...activeData, year: newYear } }));
        },
        [activeData, setActive]
    );

    const handleHistoryYearChange = useCallback(
        (historyYear: number) => {
            handleYearChange(historyYear);
            onHistoryYearChange?.();
        },
        [handleYearChange, onHistoryYearChange]
    );

    const handleToggleRemoving = useCallback(async (): Promise<void> => {
        if (!activeData) {
            return;
        }
        setUpdating(activeData, true);
        await setProductRemoving({
            group,
            name,
            ...(productId ? { productId } : {}),
            year,
            removing: !removingYear,
        }).finally(() => setUpdating(activeData, false));
    }, [activeData, group, name, productId, year, removingYear, setUpdating, setProductRemoving]);

    if (!activeData) {
        return null;
    }

    return (
        <Stack gap={4} data-year-bar>
            {(isAnnual || leadingAction) && (
                <Group gap="xs" wrap="nowrap" align="center" data-product-year-actions>
                    {leadingAction}
                    {isAnnual && (
                        <>
                            <SegmentedControl
                                size="sm"
                                withItemsBorders={false}
                                style={{ flex: 1 }}
                                data={yearOptions
                                    .filter((y) => !disabled || y !== 0 || year === 0)
                                    .map((y) => {
                                        const old = y <= thisYear - OLD_YEARS_THRESHOLD;
                                        const preferred = isPreferred(y, activeProduct?.years ?? []);
                                        const removing = !!activeProduct?.years?.find((yy) => yy.year === y)?.removing;
                                        return {
                                            value: String(y),
                                            label: (
                                                <span
                                                    data-year-option
                                                    data-current={y === year || undefined}
                                                    data-old={old || undefined}
                                                    data-preferred={preferred || undefined}
                                                    data-removing={removing || undefined}
                                                    aria-label={
                                                        dirtyYears.includes(y)
                                                            ? `${y}, ${_('Unsaved changes')}`
                                                            : undefined
                                                    }
                                                >
                                                    {y}
                                                    {dirtyYears.includes(y) && (
                                                        <PencilIcon size={12} aria-hidden="true" data-dirty-year-icon />
                                                    )}
                                                </span>
                                            ),
                                        };
                                    })}
                                value={String(year)}
                                onChange={(v) => handleYearChange(Number(v))}
                                disabled={disabled && year === 0}
                            />
                            {!!year && (
                                <IconButtonTooltip>
                                    <ActionIcon
                                        variant={removingYear ? 'filled' : 'subtle'}
                                        color={removingYear ? 'negative' : 'gray'}
                                        onClick={handleToggleRemoving}
                                        disabled={disabled}
                                        aria-label={_('Removing this year?')}
                                        aria-pressed={removingYear}
                                    >
                                        <RecycledIcon size={16} />
                                    </ActionIcon>
                                </IconButtonTooltip>
                            )}
                            {historyOnlyYears.length > 0 && (
                                <Menu position="bottom-end" withinPortal={false}>
                                    <IconButtonTooltip label={_('History years')}>
                                        <span style={{ display: 'inline-flex' }}>
                                            <Menu.Target>
                                                <ActionIcon
                                                    variant="subtle"
                                                    color="gray"
                                                    disabled={disabled}
                                                    aria-label={_('History years')}
                                                >
                                                    <HistoryTabIcon size={16} />
                                                </ActionIcon>
                                            </Menu.Target>
                                        </span>
                                    </IconButtonTooltip>
                                    <Menu.Dropdown
                                        className="history-years-menu-dropdown"
                                        style={{ maxHeight: 240, overflowY: 'auto' }}
                                    >
                                        {historyOnlyYears.map((historyYear) => (
                                            <Menu.Item
                                                key={historyYear}
                                                className="history-years-menu-item"
                                                data-current={historyYear === year || undefined}
                                                onClick={() => handleHistoryYearChange(historyYear)}
                                            >
                                                {historyYear}
                                            </Menu.Item>
                                        ))}
                                    </Menu.Dropdown>
                                </Menu>
                            )}
                        </>
                    )}
                </Group>
            )}
            <div data-product-year-totals>
                <div data-year-total data-dialog-year-total data-product-stock-total>
                    {liveAmounts.length > 0 && (
                        <AnnotatedTotalAmounts
                            group={group}
                            amounts={liveAmounts}
                            expiryToleranceDays={activeProduct?.expiryToleranceDays}
                        />
                    )}
                </div>
                {isAnnual && (
                    <div data-year-total data-dialog-year-total data-product-summary-total>
                        {summaryAmounts?.length ? <SummaryAmounts group={group} amounts={summaryAmounts} /> : null}
                    </div>
                )}
            </div>
        </Stack>
    );
}
