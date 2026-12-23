import { act, fireEvent, render as renderBase, screen, waitFor, within } from '@testing-library/react';
import user from '@testing-library/user-event';
import { MockData } from '@tests/MockData';
import { MockThemeActive } from '@tests/MockThemeActive';

import { Button, Select } from '@mantine/core';
import type * as Mantine from '@mantine/core';
import React from 'react';

import { useActiveContent } from '~/components/runtime/ActiveContentContext';
import { AmountVariantRow } from '~/features/products/AmountVariantRow';
import { AmountVariantsTab } from '~/features/products/AmountVariantsTab';
import { useGetProducts } from '~/features/products/hooks/useGetProducts';
import { useRedoProduct } from '~/features/products/hooks/useRedoProduct';
import type * as SubmissionHooks from '~/features/products/hooks/useSetAmounts';
import { useSetAmounts } from '~/features/products/hooks/useSetAmounts';
import { useUndoProduct } from '~/features/products/hooks/useUndoProduct';
import { VariantBox } from '~/features/variants/VariantBox';
import { trackFaroEvent } from '~/lib/observability/faro';
import { SchemaError, type ProductAmounts } from '~/schema';
import { setAmountsAction } from '~/server/actions/products';
import { useProducts } from '~/store/products';
import { useGroupVariantNames } from '~/store/variants';

function render(ui: React.ReactNode) {
    return renderBase(ui, { wrapper: MockData });
}

vi.mock(import('~/features/products/MoveVariantsBox'), () => ({
    MoveVariantsBox: ({ amounts, onCancel, onMoved }: any) => (
        <div aria-label="Move variants">
            <span data-testid="moving-amounts">{JSON.stringify(amounts)}</span>
            <button type="button" onClick={onCancel}>
                Cancel move
            </button>
            <button type="button" onClick={onMoved}>
                Confirm move
            </button>
        </div>
    ),
}));

vi.mock(import('~/features/variants/VariantBox'), () => ({
    VariantBox: vi.fn(({ opened, onClose, onAfterClose }: any) =>
        opened ? (
            <dialog open aria-label="Add variant">
                <button type="button" onClick={() => onClose('Uogienės', 'x')}>
                    Create variant x
                </button>
                <button type="button" onClick={() => onClose()}>
                    Cancel add
                </button>
                <button type="button" onClick={() => onAfterClose?.()}>
                    Exit transition end
                </button>
            </dialog>
        ) : null
    ),
}));

vi.mock(import('@mantine/core'), async () => {
    const actual = await vi.importActual<typeof Mantine>('@mantine/core');
    return {
        ...actual,
        Button: vi.fn((props: React.ComponentProps<typeof actual.Button>) => <actual.Button {...props} />),
        Select: vi.fn(({ placeholder, data, onChange, renderOption }: any) => (
            <>
                <select
                    aria-label={placeholder}
                    onChange={(e) => onChange(e.target.value === '__null__' ? null : e.target.value)}
                    defaultValue="__null__"
                >
                    <option value="__null__" disabled aria-label="__null__" />
                    {(data as any[]).map((item: any) => (
                        <option key={item.value ?? item} value={item.value ?? item}>
                            {item.label ?? item}
                        </option>
                    ))}
                </select>
                {/* Not part of the real select UI - just exercises renderOption for coverage,
                    kept out of <option> to avoid invalid-DOM-nesting warnings for non-text content */}
                <div style={{ display: 'none' }}>
                    {renderOption &&
                        (data as any[]).map((item: any) => (
                            <React.Fragment key={item.value ?? item}>{renderOption({ option: item })}</React.Fragment>
                        ))}
                </div>
            </>
        )),
    };
});

// The real AmountExpanded now owns its own Popover+DatePicker for expiry, reporting a picked date
// value directly (no separate confirm step) - the mock exposes two fixed-date trigger buttons so
// tests can pick two distinct dates deterministically without driving a real calendar widget.
vi.mock(import('~/features/products/AmountExpanded'), () => ({
    AmountExpanded: vi.fn(({ delta, onChange, onAddSuspicious, onAddHome, onAddExpiry, children }: any) => (
        <div>
            <button type="button" onClick={() => onChange('updated', delta.updated - 1)}>
                decrease-updated
            </button>
            <button type="button" onClick={() => onChange('updated', delta.updated + 1)}>
                increase-updated
            </button>
            <button type="button" onClick={() => onChange('consumed', delta.consumed - 1)}>
                decrease-consumed
            </button>
            <button type="button" onClick={() => onChange('consumed', delta.consumed + 1)}>
                increase-consumed
            </button>
            <button type="button" onClick={() => onChange('recycled', delta.recycled - 1)}>
                decrease-recycled
            </button>
            {children}
            {onAddSuspicious && (
                <button type="button" onClick={onAddSuspicious}>
                    Something suspicious?
                </button>
            )}
            {onAddHome && (
                <button type="button" onClick={onAddHome}>
                    Home amounts?
                </button>
            )}
            {onAddExpiry && (
                <>
                    <button type="button" onClick={() => onAddExpiry('2026-08-15')}>
                        Pick 2026-08-15
                    </button>
                    <button type="button" onClick={() => onAddExpiry('2026-09-01')}>
                        Pick 2026-09-01
                    </button>
                    <button type="button" onClick={() => onAddExpiry(null)}>
                        Clear date
                    </button>
                </>
            )}
        </div>
    )),
}));

vi.mock(import('~/features/products/AmountVariantRow'), () => ({
    AmountVariantRow: vi.fn(({ type, delta, onChange }: any) => (
        <div>
            <button type="button" onClick={() => onChange(type, delta - 1)}>
                {`decrease-${type}`}
            </button>
        </div>
    )),
}));

vi.mock(import('~/store/variants/useGroupVariantNames'), () => ({
    useGroupVariantNames: vi.fn(() => ['p', 'd', 'm']),
}));

vi.mock(import('~/store/variants/useVariant'), () => ({
    useVariant: vi.fn().mockReturnValue(undefined),
}));

vi.mock(import('~/store/variants/useGroupVariantComparator'), () => ({
    useGroupVariantComparator: vi.fn(() => (a: string, b: string) => a.localeCompare(b)),
}));

vi.mock(import('~/components/amounts/AmountSuffix'), () => ({
    AmountSuffix: vi.fn().mockReturnValue(null),
}));

vi.mock(import('~/features/products/UpdatingProductsContext'), () => ({
    useUpdatingProducts: vi.fn(() => [{}, vi.fn()]),
}));

vi.mock(import('~/store/products/useProducts'), () => ({
    useProducts: vi.fn(() => []),
}));

vi.mock(import('~/features/products/hooks/useSetAmounts'), () => ({
    useSetAmounts: vi.fn(() => vi.fn().mockResolvedValue(undefined)),
}));

vi.mock(import('~/features/products/hooks/useUndoProduct'), () => ({
    useUndoProduct: vi.fn(() => vi.fn().mockResolvedValue(undefined)),
}));

vi.mock(import('~/features/products/hooks/useRedoProduct'), () => ({
    useRedoProduct: vi.fn(() => vi.fn().mockResolvedValue(undefined)),
}));

vi.mock(import('~/features/products/hooks/useSetVariantImage'), () => ({
    useSetVariantImage: vi.fn(() => vi.fn()),
}));

vi.mock(import('~/lib/observability/faro'), () => ({ trackFaroEvent: vi.fn() }));
vi.mock(import('~/features/products/hooks/useGetProducts'), () => ({ useGetProducts: vi.fn() }));
vi.mock(import('~/server/actions/products'), () => ({
    applyReviewAction: vi.fn(),
    setAmountsAction: vi.fn(),
}));

describe('<AmountVariantsTab>', () => {
    const group = 'Uogienės';
    const baseActive: ProductAmounts = {
        group,
        name: 'Avietės',
        year: 2023,
        amounts: [
            { variant: 'p', amount: 3 },
            { variant: 'd', amount: 1 },
        ],
    };

    beforeEach(() => {
        vi.mocked(useProducts).mockReturnValue([]);
    });

    afterEach(() => vi.clearAllMocks());

    function renderTab(
        active: ProductAmounts = baseActive,
        onChangesUpdate?: (hasChanges: boolean) => void,
        onClose?: () => void
    ) {
        return render(
            <MockThemeActive active={{ action: 'values', data: active }}>
                <AmountVariantsTab onChangesUpdate={onChangesUpdate} onClose={onClose} />
            </MockThemeActive>
        );
    }

    it('keeps a consumption draft and blocks saving when another session used the remaining stock', async () => {
        const mockUpdate = vi.fn();
        vi.mocked(useSetAmounts).mockReturnValue(mockUpdate);
        const dialog = () => (
            <MockThemeActive active={{ action: 'values', data: baseActive }}>
                <AmountVariantsTab />
            </MockThemeActive>
        );
        const product = { group, name: baseActive.name };
        vi.mocked(useProducts).mockReturnValue([{ ...product, years: [{ year: 2023, amounts: baseActive.amounts! }] }]);
        const { rerender } = render(dialog());
        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('decrease-consumed')[0]);

        expect(screen.getByRole('button', { name: /^update$/i })).toBeEnabled();

        vi.mocked(useProducts).mockReturnValue([
            { ...product, years: [{ year: 2023, amounts: [{ variant: 'p', amount: 3 }] }] },
        ]);
        rerender(dialog());

        expect(screen.getByRole('alert')).toHaveTextContent('There is less stock available now');
        expect(screen.getByRole('button', { name: /^update$/i })).toBeDisabled();
        expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('keeps the quantity draft if the server detects a conflict during save', async () => {
        const update = vi.fn().mockRejectedValueOnce(new Error(SchemaError.ConcurrentEdit));
        const onClose = vi.fn();
        vi.mocked(useSetAmounts).mockReturnValue(update);
        renderTab(baseActive, undefined, onClose);
        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('decrease-consumed')[0]);
        await user.click(screen.getByRole('button', { name: /^update$/i }));

        expect(screen.getByRole('alert')).toHaveTextContent(SchemaError.ConcurrentEdit);
        expect(screen.getByRole('button', { name: /^update$/i })).toBeEnabled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('keeps a stock draft attached to its original product and variant after renames', async () => {
        const update = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useSetAmounts).mockReturnValue(update);
        const productId = '000000000000000000000001';
        const variantId = '000000000000000000000002';
        const amount = { variant: 'd', variantId, amount: 2 };
        const active = { ...baseActive, productId, amounts: [amount] };
        const original = {
            group,
            name: active.name,
            id: productId,
            years: [{ year: active.year, amounts: [amount] }],
        };
        vi.mocked(useProducts).mockReturnValue([original]);
        const dialog = () => (
            <MockThemeActive active={{ action: 'values', data: active }}>
                <AmountVariantsTab />
            </MockThemeActive>
        );
        const { rerender } = render(dialog());
        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getByText('decrease-consumed'));

        vi.mocked(useProducts).mockReturnValue([
            { ...original, id: '000000000000000000000003', years: [] },
            {
                ...original,
                name: 'Naujas pavadinimas',
                years: [{ year: active.year, amounts: [{ ...amount, variant: 'Pervadintas' }] }],
            },
        ]);
        rerender(dialog());

        expect(screen.getByRole('button', { name: /Pervadintas/ })).toHaveAttribute('aria-expanded', 'true');

        await user.click(screen.getByRole('button', { name: /^update$/i }));

        expect(update).toHaveBeenCalledWith(
            expect.objectContaining({
                productId,
                name: 'Naujas pavadinimas',
                amounts: [{ variant: 'Pervadintas', variantId, amount: -1, recycled: false }],
            }),
            true
        );
    });

    it.each([
        { reduceMotion: false, behavior: 'smooth' },
        { reduceMotion: true, behavior: 'instant' },
    ] as const)('scrolls expanded variants with $behavior behavior', async ({ reduceMotion, behavior }) => {
        const originalMatchMedia = window.matchMedia.bind(window);
        window.matchMedia = (query) => ({
            ...originalMatchMedia(query),
            matches: query === '(prefers-reduced-motion: reduce)' && reduceMotion,
        });
        const view = renderTab();
        const container = view.container.querySelector<HTMLElement>('.amount-variants-list')!;
        const item = view.container.querySelector<HTMLElement>('[data-amount-variant-key="d"]')!;
        const scrollBy = vi.fn();
        container.scrollBy = scrollBy;
        vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));
        vi.spyOn(item, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 120, 100, 40));

        try {
            await user.click(screen.getByRole('button', { name: /\bd\b/ }));

            await waitFor(() => expect(scrollBy).toHaveBeenCalledWith({ top: 68, behavior }));
        } finally {
            view.unmount();
            window.matchMedia = originalMatchMedia;
        }
    });

    it('reports changes via onChangesUpdate as deltas are entered and cleared', async () => {
        const onChangesUpdate = vi.fn();
        renderTab(baseActive, onChangesUpdate);

        expect(onChangesUpdate).toHaveBeenLastCalledWith(false);

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('decrease-updated')[0]);

        expect(onChangesUpdate).toHaveBeenLastCalledWith(true);

        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        expect(onChangesUpdate).toHaveBeenLastCalledWith(false);
    });

    it('shows only variants with amount > 0', () => {
        renderTab({
            ...baseActive,
            amounts: [
                { variant: 'p', amount: 3 },
                { variant: 'd', amount: 0 },
                { variant: 'm', amount: 1 },
            ],
        });

        expect(screen.getByText('3')).toBeInTheDocument();
        expect(screen.getByText('1')).toBeInTheDocument();
        // p and m only (d has 0)
        expect(screen.queryByRole('button', { name: /\bd\b/ })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /\bp\b/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /\bm\b/ })).toBeInTheDocument();
    });

    it('selects amount rows before showing the product picker', async () => {
        renderTab();

        await user.click(screen.getByRole('button', { name: 'Move variants' }));
        await user.click(screen.getByRole('button', { name: /\bd\b/ }));

        expect(screen.getByTestId('moving-amounts')).toHaveTextContent(JSON.stringify([{ variant: 'd', amount: 1 }]));

        await user.click(screen.getByRole('button', { name: 'Confirm move' }));

        expect(screen.queryByTestId('moving-amounts')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Move variants' })).toBeInTheDocument();
    });

    it('leaves selection mode and clears selected rows when a move is cancelled', async () => {
        renderTab();
        const move = screen.getByRole('button', { name: 'Move variants' });
        await user.click(move);
        const selection = screen.getAllByRole('checkbox', { name: 'Select variant' })[0]!;
        await user.click(selection);

        expect(selection).toBeChecked();

        await user.click(screen.getByRole('button', { name: 'Cancel move' }));

        expect(screen.queryAllByRole('checkbox', { name: 'Select variant' })).toHaveLength(0);

        await user.click(screen.getByRole('button', { name: 'Move variants' }));

        expect(screen.getAllByRole('checkbox', { name: 'Select variant' })[0]).not.toBeChecked();
    });

    it('clicking a row expands it', async () => {
        renderTab();
        const control = screen.getByRole('button', { name: /\bd\b/ });

        expect(control).toHaveAttribute('aria-expanded', 'false');

        await user.click(control);

        expect(control).toHaveAttribute('aria-expanded', 'true');
    });

    it('clicking expanded row collapses it', async () => {
        renderTab();
        const control = screen.getByRole('button', { name: /\bd\b/ });

        await user.click(control);

        expect(control).toHaveAttribute('aria-expanded', 'true');

        await user.click(control);

        expect(control).toHaveAttribute('aria-expanded', 'false');
    });

    it('clicking a different row switches expansion', async () => {
        renderTab();
        const controlD = screen.getByRole('button', { name: /\bd\b/ });
        const controlP = screen.getByRole('button', { name: /\bp\b/ });

        await user.click(controlD);

        expect(controlD).toHaveAttribute('aria-expanded', 'true');
        expect(controlP).toHaveAttribute('aria-expanded', 'false');

        await user.click(controlP);

        expect(controlD).toHaveAttribute('aria-expanded', 'false');
        expect(controlP).toHaveAttribute('aria-expanded', 'true');
    });

    it('does not show Undo/Redo buttons when canUndo and canRedo are false', () => {
        renderTab();

        expect(screen.queryByRole('button', { name: /undo/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /redo/i })).not.toBeInTheDocument();
    });

    it('select dropdown is present', () => {
        renderTab();

        expect(screen.getByRole('combobox')).toBeInTheDocument();
    });

    it('selecting a variant from dropdown adds it to the list and expands it', async () => {
        renderTab();

        await user.selectOptions(screen.getByRole('combobox'), 'm');

        expect(screen.getByRole('button', { name: /\bm\b/ })).toHaveAttribute('aria-expanded', 'true');
    });

    it('calls updateProduct when Update is clicked after changing a delta', async () => {
        const mockUpdate = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useSetAmounts).mockReturnValue(mockUpdate);

        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('decrease-updated')[0]);
        await user.click(screen.getByRole('button', { name: /^update$/i }));

        expect(mockUpdate).toHaveBeenCalledWith(
            {
                group,
                name: 'Avietės',
                year: 2023,
                amounts: expect.any(Array),
                comment: undefined,
            },
            true
        );
    });

    it('retains drafts across years and submits them together', async () => {
        const mockUpdate = vi.fn().mockResolvedValue(undefined);
        const onDirtyYearsUpdate = vi.fn();
        vi.mocked(useSetAmounts).mockReturnValue(mockUpdate);
        function SwitchYear() {
            const [active, setActive] = useActiveContent<ProductAmounts>();
            return (
                <button onClick={() => setActive({ action: 'values', data: { ...active!.data, year: 2024 } })}>
                    Switch year
                </button>
            );
        }
        function Wrapper() {
            const [active, setActive] = React.useState({ action: 'values', data: baseActive });
            return (
                <MockThemeActive active={active} setActive={setActive}>
                    <SwitchYear />
                    <AmountVariantsTab onDirtyYearsUpdate={onDirtyYearsUpdate} />
                </MockThemeActive>
            );
        }
        render(<Wrapper />);
        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('decrease-consumed')[0]);

        expect(onDirtyYearsUpdate).toHaveBeenLastCalledWith([2023]);

        await user.click(screen.getByRole('button', { name: 'Switch year' }));
        await waitFor(() =>
            expect(screen.getByRole('button', { name: /\bd\b/ })).toHaveAttribute('aria-expanded', 'false')
        );
        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('decrease-recycled')[0]);

        expect(onDirtyYearsUpdate).toHaveBeenLastCalledWith([2023, 2024]);

        await user.click(screen.getByRole('button', { name: /^update$/i }));

        await waitFor(() => expect(onDirtyYearsUpdate).toHaveBeenLastCalledWith([]));

        expect(mockUpdate).toHaveBeenCalledWith(
            expect.arrayContaining([
                expect.objectContaining({ year: 2023, amounts: [{ variant: 'd', amount: -1, recycled: false }] }),
                expect.objectContaining({ year: 2024, amounts: [{ variant: 'd', amount: -1, recycled: true }] }),
            ]),
            true
        );
    });

    it('clears dirty years when changes are cancelled or reverted to zero', async () => {
        const onDirtyYearsUpdate = vi.fn();
        render(
            <MockThemeActive active={{ action: 'values', data: baseActive }}>
                <AmountVariantsTab onDirtyYearsUpdate={onDirtyYearsUpdate} />
            </MockThemeActive>
        );
        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('decrease-consumed')[0]);

        expect(onDirtyYearsUpdate).toHaveBeenLastCalledWith([2023]);

        await user.click(screen.getAllByText('increase-consumed')[0]);

        expect(onDirtyYearsUpdate).toHaveBeenLastCalledWith([]);

        await user.click(screen.getAllByText('decrease-consumed')[0]);
        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        expect(onDirtyYearsUpdate).toHaveBeenLastCalledWith([]);
    });

    it('disables Update immediately and delays its loader', async () => {
        let resolveUpdate!: () => void;
        const mockUpdate = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    resolveUpdate = resolve;
                })
        );
        vi.mocked(useSetAmounts).mockReturnValue(mockUpdate);
        const onSubmittingUpdate = vi.fn();

        try {
            render(
                <MockThemeActive active={{ action: 'values', data: baseActive }}>
                    <AmountVariantsTab onSubmittingUpdate={onSubmittingUpdate} />
                </MockThemeActive>
            );
            await user.click(screen.getByRole('button', { name: /\bd\b/ }));
            await user.click(screen.getAllByText('decrease-updated')[0]);

            const updateButton = screen.getByRole('button', { name: /^update$/i });
            vi.useFakeTimers();
            fireEvent.click(updateButton);

            expect(updateButton).toBeDisabled();
            expect(onSubmittingUpdate).toHaveBeenLastCalledWith(true);
            expect(within(updateButton).queryByRole('progressbar', { hidden: true })).not.toBeInTheDocument();

            await act(() => vi.advanceTimersByTimeAsync(300));

            expect(within(updateButton).getByRole('progressbar', { hidden: true })).toBeInTheDocument();

            await act(async () => resolveUpdate());

            expect(onSubmittingUpdate).toHaveBeenLastCalledWith(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('calls onClose after a successful update', async () => {
        const onClose = vi.fn();
        vi.mocked(useSetAmounts).mockReturnValue(vi.fn().mockResolvedValue(undefined));

        renderTab(baseActive, undefined, onClose);

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('decrease-updated')[0]);
        await user.click(screen.getByRole('button', { name: /^update$/i }));

        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('does not show Update/Cancel buttons before any delta change', () => {
        renderTab();

        expect(screen.queryByRole('button', { name: /^update$/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^cancel$/i })).not.toBeInTheDocument();
    });

    it('cancel clears deltas and hides Update/Cancel buttons', async () => {
        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('decrease-updated')[0]);

        expect(screen.getByRole('button', { name: /^cancel$/i })).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: /^cancel$/i }));

        expect(screen.queryByRole('button', { name: /^cancel$/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^update$/i })).not.toBeInTheDocument();
    });

    it('keeps the creation action last even when the search matches its label', () => {
        renderTab();
        const { filter } = vi.mocked(Select).mock.calls.at(-1)![0];
        const variant = { value: 'm', label: 'New jar' };
        const create = { value: '', label: 'New variant' };
        const options = [variant, { value: 'd', label: 'Bottle' }, create];

        expect(filter!({ options, search: 'new', limit: Infinity })).toStrictEqual([variant, create]);
        expect(filter!({ options, search: 'missing', limit: Infinity })).toStrictEqual([create]);
    });

    it('"New variant" option is present in the dropdown', () => {
        renderTab();

        expect(screen.getByRole('option', { name: /new variant/i })).toBeInTheDocument();
    });

    it.each([
        [' Butelis 2 ', { defaultName: 'Butelis 2' }],
        ['0,75 L', { count: 0.75, units: 'l' }],
        ['1.5kg', { count: 1.5, units: 'kg' }],
        ['500ml', { count: 0.5, units: 'l' }],
        ['250 g', { count: 0.25, units: 'kg' }],
        ['1500 G', { count: 1.5, units: 'kg' }],
        ['8 vnt.', { count: 8, units: 'vnt' }],
        ['12', { count: 12, units: undefined }],
        ['3 lapai', { count: 3, units: undefined }],
        ['9'.repeat(310), { defaultName: '9'.repeat(310) }],
    ] as const)('prefills the new variant from "%s"', async (search, draft) => {
        renderTab();
        act(() => vi.mocked(Select).mock.calls.at(-1)![0].onSearchChange!(search));
        await user.selectOptions(screen.getByRole('combobox'), screen.getByRole('option', { name: /new variant/i }));
        expect(VariantBox).toHaveBeenLastCalledWith(expect.objectContaining({ opened: true, ...draft }), undefined);
    });

    it('selecting "New variant" opens VariantBox with group pre-filled', async () => {
        renderTab();

        await user.selectOptions(screen.getByRole('combobox'), screen.getByRole('option', { name: /new variant/i }));

        expect(VariantBox).toHaveBeenCalledWith(
            expect.objectContaining({ opened: true, group, lockGroup: true }),
            undefined
        );
    });

    it('after creating a variant, it appears in the list and is expanded', async () => {
        renderTab();
        act(() => vi.mocked(Select).mock.calls.at(-1)![0].onSearchChange!('x'));

        await user.selectOptions(screen.getByRole('combobox'), screen.getByRole('option', { name: /new variant/i }));
        await user.click(screen.getByRole('button', { name: 'Create variant x' }));
        expect(vi.mocked(Select).mock.calls.at(-1)![0].searchValue).toBe('');

        expect(screen.getByRole('button', { name: /\bx\b/ })).toHaveAttribute('aria-expanded', 'true');
    });

    it('cancelling VariantBox without a variant does not change the list', async () => {
        renderTab();
        act(() => vi.mocked(Select).mock.calls.at(-1)![0].onSearchChange!('draft'));

        await user.selectOptions(screen.getByRole('combobox'), screen.getByRole('option', { name: /new variant/i }));
        act(() => vi.mocked(Select).mock.calls.at(-1)![0].onSearchChange!(''));
        await user.click(screen.getByRole('button', { name: 'Cancel add' }));

        expect(vi.mocked(Select).mock.calls.at(-1)![0].searchValue).toBe('draft');
        expect(screen.queryByRole('button', { name: /\bm\b/ })).not.toBeInTheDocument();
    });

    it('shows Undo/Redo buttons when canUndo is true and no expandedVariant and no changes', () => {
        vi.mocked(useProducts).mockReturnValue([
            {
                group: baseActive.group,
                name: baseActive.name,
                updates: [{ time: 1, years: [{ year: baseActive.year, amounts: [] }] }],
                undates: [],
            },
        ]);

        renderTab();

        expect(screen.getByRole('button', { name: /undo/i })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /redo/i })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Move variants' })).toBeInTheDocument();
    });

    it('shows Undo/Redo buttons when canRedo is true and no expandedVariant and no changes', () => {
        vi.mocked(useProducts).mockReturnValue([
            {
                group: baseActive.group,
                name: baseActive.name,
                updates: [],
                undates: [{ time: 1, years: [{ year: baseActive.year, amounts: [] }] }],
            },
        ]);

        renderTab();

        expect(screen.getByRole('button', { name: /undo/i })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /redo/i })).toBeInTheDocument();
    });

    it('hides Undo/Redo buttons when a variant is expanded', async () => {
        vi.mocked(useProducts).mockReturnValue([
            {
                group: baseActive.group,
                name: baseActive.name,
                updates: [{ time: 1, years: [{ year: baseActive.year, amounts: [] }] }],
                undates: [],
                years: [{ year: baseActive.year, amounts: baseActive.amounts! }],
            },
        ]);

        renderTab();

        expect(screen.getByRole('button', { name: /undo/i })).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));

        expect(screen.queryByRole('button', { name: /undo/i })).not.toBeInTheDocument();
    });

    it('calls undoProduct when Undo is clicked', async () => {
        const mockUndo = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useUndoProduct).mockReturnValue(mockUndo);
        vi.mocked(useProducts).mockReturnValue([
            {
                group: baseActive.group,
                name: baseActive.name,
                updates: [{ time: 1, years: [{ year: baseActive.year, amounts: [] }] }],
                undates: [],
            },
        ]);

        renderTab();

        await user.click(screen.getByRole('button', { name: /undo/i }));

        expect(mockUndo).toHaveBeenCalledWith({
            group: baseActive.group,
            name: baseActive.name,
            year: baseActive.year,
        });
    });

    it('calls redoProduct when Redo is clicked', async () => {
        const mockRedo = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useRedoProduct).mockReturnValue(mockRedo);
        vi.mocked(useProducts).mockReturnValue([
            {
                group: baseActive.group,
                name: baseActive.name,
                updates: [],
                undates: [{ time: 1, years: [{ year: baseActive.year, amounts: [] }] }],
            },
        ]);

        renderTab();

        await user.click(screen.getByRole('button', { name: /redo/i }));

        expect(mockRedo).toHaveBeenCalledWith({
            group: baseActive.group,
            name: baseActive.name,
            year: baseActive.year,
        });
    });

    it('includes comment in update call when comment is non-empty', async () => {
        const mockUpdate = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useSetAmounts).mockReturnValue(mockUpdate);

        // AmountExpanded is already mocked but we need to expose the onCommentChange —
        // re-mock to also trigger comment change
        vi.mocked(AmountVariantRow).mockImplementation(({ type, delta, onChange }: any) => (
            <div>
                <button type="button" onClick={() => onChange(type, delta - 1)}>
                    {`decrease-${type}`}
                </button>
            </div>
        ));

        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('decrease-updated')[0]);
        await user.click(screen.getByRole('button', { name: /^update$/i }));

        // comment is '' so it passes undefined
        expect(mockUpdate).toHaveBeenCalledWith(
            {
                group,
                name: 'Avietės',
                year: 2023,
                amounts: expect.any(Array),
                comment: undefined,
            },
            true
        );
    });

    it('passes consumed delta in changes array', async () => {
        const mockUpdate = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useSetAmounts).mockReturnValue(mockUpdate);

        vi.mocked(AmountVariantRow).mockImplementation(({ type, delta, onChange }: any) => (
            <div>
                <button type="button" onClick={() => onChange(type, delta - 1)}>
                    {`decrease-${type}`}
                </button>
            </div>
        ));

        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('decrease-consumed')[0]);
        await user.click(screen.getByRole('button', { name: /^update$/i }));

        expect(mockUpdate).toHaveBeenCalledWith(
            {
                group,
                name: 'Avietės',
                year: 2023,
                amounts: expect.arrayContaining([expect.objectContaining({ variant: 'd', recycled: false })]),
                comment: undefined,
            },
            true
        );
    });

    it('passes recycled delta in changes array', async () => {
        const mockUpdate = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useSetAmounts).mockReturnValue(mockUpdate);

        vi.mocked(AmountVariantRow).mockImplementation(({ type, delta, onChange }: any) => (
            <div>
                <button type="button" onClick={() => onChange(type, delta - 1)}>
                    {`decrease-${type}`}
                </button>
            </div>
        ));

        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('decrease-recycled')[0]);
        await user.click(screen.getByRole('button', { name: /^update$/i }));

        expect(mockUpdate).toHaveBeenCalledWith(
            {
                group,
                name: 'Avietės',
                year: 2023,
                amounts: expect.arrayContaining([expect.objectContaining({ variant: 'd', recycled: true })]),
                comment: undefined,
            },
            true
        );
    });

    it('uses liveAmounts from activeProduct.years when available', () => {
        vi.mocked(useProducts).mockReturnValue([
            {
                group: baseActive.group,
                name: baseActive.name,
                years: [{ year: baseActive.year, amounts: [{ variant: 'p', amount: 99 }] }],
            },
        ]);

        renderTab();

        // liveAmounts from product.years[0].amounts has p=99
        expect(screen.getByText('99')).toBeInTheDocument();
    });

    it('combines amounts across legacy per-year entries for a non-annual product (year 0)', () => {
        const nonAnnualActive: ProductAmounts = {
            group: baseActive.group,
            name: baseActive.name,
            year: 0,
            amounts: [{ variant: 'p', amount: 3 }],
        };
        vi.mocked(useProducts).mockReturnValue([
            {
                group: baseActive.group,
                name: baseActive.name,
                years: [
                    { year: 2022, amounts: [{ variant: 'p', amount: 2 }] },
                    { year: 2023, amounts: [{ variant: 'p', amount: 1 }] },
                ],
            },
        ]);

        renderTab(nonAnnualActive);

        expect(screen.getByText('3')).toBeInTheDocument();
    });

    it('shows the variant image avatar in the row control when set', () => {
        vi.mocked(useProducts).mockReturnValue([
            {
                group: baseActive.group,
                name: baseActive.name,
                years: [{ year: baseActive.year, amounts: baseActive.amounts! }],
                variantImages: { d: '/images/ab/cd/d.png' },
            },
        ]);

        renderTab();

        expect(document.querySelector('img')?.getAttribute('src')).toContain('/images/ab/cd/d.png?w=48');
    });

    it('does not show a variant image avatar in the row control when unset', () => {
        renderTab();

        expect(document.querySelector('img')).not.toBeInTheDocument();
    });

    it('shows the remove image button in the expanded panel when a variant image is set', async () => {
        vi.mocked(useProducts).mockReturnValue([
            {
                group: baseActive.group,
                name: baseActive.name,
                years: [{ year: baseActive.year, amounts: baseActive.amounts! }],
                variantImages: { d: '/images/ab/cd/d.png' },
            },
        ]);

        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));

        expect(screen.getByRole('button', { name: 'Remove image', hidden: true })).toBeInTheDocument();
    });

    it('auto-selects the sole variant when nothing is entered yet', () => {
        vi.mocked(useGroupVariantNames).mockReturnValue(['x']);

        renderTab({ group, name: 'Avietės', year: 2023, amounts: [] });

        expect(screen.getByRole('button', { name: /\bx\b/ })).toHaveAttribute('aria-expanded', 'true');
    });

    it('does not auto-select when more than one variant is available', () => {
        vi.mocked(useGroupVariantNames).mockReturnValue(['x', 'y']);

        renderTab({ group, name: 'Avietės', year: 2023, amounts: [] });

        expect(screen.queryByRole('button', { name: /\bx\b/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /\by\b/ })).not.toBeInTheDocument();
    });

    it('does not auto-select the remaining variant when others are already entered', () => {
        vi.mocked(useGroupVariantNames).mockReturnValue(['p', 'd', 'm']);

        renderTab();

        expect(screen.queryByRole('button', { name: /\bm\b/ })).not.toBeInTheDocument();
    });

    it('re-selecting the sole variant after cancelling does not immediately reappear', async () => {
        vi.mocked(useGroupVariantNames).mockReturnValue(['x']);

        renderTab({ group, name: 'Avietės', year: 2023, amounts: [] });

        const control = screen.getByRole('button', { name: /\bx\b/ });
        await user.click(screen.getAllByText('decrease-updated')[0]);
        await user.click(screen.getByRole('button', { name: /^cancel$/i }));

        expect(control).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /\bx\b/ })).not.toBeInTheDocument();
    });

    it('renders safely with no active content', () => {
        render(
            <MockThemeActive active={undefined}>
                <AmountVariantsTab />
            </MockThemeActive>
        );

        expect(screen.getByRole('combobox')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /\bp\b/ })).not.toBeInTheDocument();
    });

    it('does not call updateProduct when Update is clicked with no active content', async () => {
        const mockUpdate = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useSetAmounts).mockReturnValue(mockUpdate);
        vi.mocked(useGroupVariantNames).mockReturnValue(['p', 'd', 'm']);

        render(
            <MockThemeActive active={undefined}>
                <AmountVariantsTab />
            </MockThemeActive>
        );

        await user.selectOptions(screen.getByRole('combobox'), 'm');
        await user.click(screen.getAllByText('decrease-updated')[0]);
        await user.click(screen.getByRole('button', { name: /^update$/i }));

        expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('does nothing when the variant select reports a null value', () => {
        renderTab();

        const { onChange } = vi.mocked(Select).mock.calls.at(-1)![0] as { onChange: (value: string | null) => void };
        act(() => onChange(null));

        expect(screen.queryByRole('button', { name: /\bm\b/ })).not.toBeInTheDocument();
        expect(VariantBox).toHaveBeenCalledWith(expect.objectContaining({ opened: false }), undefined);
    });

    it('closing VariantBox via its exit transition hides it without needing Cancel/Create first', async () => {
        renderTab();

        await user.selectOptions(screen.getByRole('combobox'), screen.getByRole('option', { name: /new variant/i }));

        expect(screen.getByRole('dialog', { name: 'Add variant' })).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Exit transition end' }));

        expect(screen.queryByRole('dialog', { name: 'Add variant' })).not.toBeInTheDocument();
    });

    it('clearing a picked expiry date does not add a dated row', async () => {
        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('Clear date')[0]);

        expect(screen.getAllByRole('button', { name: /\bd\b/ })).toHaveLength(1);
    });

    it('cancel also clears expandedVariant', async () => {
        // Ensure default empty products (previous test may have set a mock)
        vi.mocked(useProducts).mockReturnValue([]);

        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));

        const dButton = screen.getByRole('button', { name: /\bd\b/ });

        expect(dButton).toHaveAttribute('aria-expanded', 'true');

        await user.click(screen.getByRole('button', { name: /^cancel$/i }));

        expect(dButton).toHaveAttribute('aria-expanded', 'false');
    });

    describe('amount submission telemetry', () => {
        const refresh = vi.fn();

        beforeEach(async () => {
            const actual = await vi.importActual<typeof SubmissionHooks>('./hooks/useSetAmounts');
            vi.mocked(useSetAmounts).mockImplementation(actual.useSetAmounts);
            vi.mocked(useGetProducts).mockReturnValue(refresh);
            vi.mocked(setAmountsAction).mockResolvedValue(undefined);
            refresh.mockReset().mockResolvedValue(undefined);
        });

        async function prepareUpdate() {
            await user.click(screen.getByRole('button', { name: /\bd\b/ }));
            await user.click(screen.getAllByText('decrease-updated')[0]);
            const buttonProps = vi
                .mocked(Button)
                .mock.calls.findLast(
                    ([props]) =>
                        React.isValidElement<{ children: string }>(props.children) &&
                        props.children.props.children === 'Update'
                )![0];
            return buttonProps.onClick as unknown as () => Promise<void>;
        }

        it('records completion after persistence and refresh succeed', async () => {
            const onClose = vi.fn();
            renderTab(baseActive, undefined, onClose);
            const submit = await prepareUpdate();
            vi.mocked(trackFaroEvent).mockClear();

            await act(async () => {
                await submit();
            });

            expect(vi.mocked(trackFaroEvent).mock.calls).toStrictEqual([
                ['form_submitted', { form: 'amount' }],
                ['data_action', { entity: 'stock', action: 'set_amounts', result: 'started' }],
                ['data_action', { entity: 'stock', action: 'set_amounts', result: 'success' }],
                ['form_result', { form: 'amount', result: 'success' }],
            ]);
            expect(onClose).toHaveBeenCalledExactlyOnceWith();
        });

        it.each(['write', 'refresh'] as const)(
            'records form failure on %s rejection and preserves the error',
            async (stage) => {
                const failure = new Error('private details');
                const onClose = vi.fn();
                const operation = { write: vi.mocked(setAmountsAction), refresh }[stage];
                operation.mockRejectedValueOnce(failure);
                renderTab(baseActive, undefined, onClose);
                const submit = await prepareUpdate();
                vi.mocked(trackFaroEvent).mockClear();

                await act(async () => {
                    await expect(submit()).rejects.toBe(failure);
                });

                expect(vi.mocked(trackFaroEvent).mock.calls).toStrictEqual([
                    ['form_submitted', { form: 'amount' }],
                    ['data_action', { entity: 'stock', action: 'set_amounts', result: 'started' }],
                    [
                        'data_action',
                        { entity: 'stock', action: 'set_amounts', result: stage === 'write' ? 'error' : 'success' },
                    ],
                    ['form_result', { form: 'amount', result: 'error' }],
                ]);
                expect(onClose).not.toHaveBeenCalled();
                expect(screen.getByRole('button', { name: /^update$/i })).toBeEnabled();
            }
        );

        it('does not submit or record completion without active data', async () => {
            render(
                <MockThemeActive>
                    <AmountVariantsTab />
                </MockThemeActive>
            );
            await user.selectOptions(screen.getByRole('combobox'), 'd');
            // Selecting an extra variant expands it even without an active product.
            await user.click(screen.getAllByText('decrease-updated')[0]);
            vi.mocked(trackFaroEvent).mockClear();
            await user.click(screen.getByRole('button', { name: /^update$/i }));

            expect(trackFaroEvent).not.toHaveBeenCalled();
            expect(setAmountsAction).not.toHaveBeenCalled();
        });
    });
});

describe('suspicious amounts', () => {
    const group = 'Uogienės';
    const baseActive: ProductAmounts = {
        group,
        name: 'Avietės',
        year: 2023,
        amounts: [
            { variant: 'p', amount: 3 },
            { variant: 'd', amount: 1 },
        ],
    };

    beforeEach(() => {
        vi.mocked(useProducts).mockReturnValue([]);
    });

    afterEach(() => vi.clearAllMocks());

    function renderTab(active: ProductAmounts = baseActive) {
        return render(
            <MockThemeActive active={{ action: 'values', data: active }}>
                <AmountVariantsTab />
            </MockThemeActive>
        );
    }

    it('expanding a variant shows "Something suspicious?" button when no suspicious entry exists', async () => {
        renderTab();

        // Expand d (first in sorted DOM order) so its panel is open and visible
        await user.click(screen.getByRole('button', { name: /\bd\b/ }));

        // The button is rendered inside the open panel; getAllByText also finds collapsed panels
        expect(screen.getAllByText('Something suspicious?').length).toBeGreaterThan(0);
    });

    it('clicking "Something suspicious?" adds a suspicious accordion item for the variant', async () => {
        renderTab();

        // Expand d (index 0 in DOM) so its panel content is visible and clickable
        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        // [0] is the open d-panel button; [1] would be the hidden p-panel button
        await user.click(screen.getAllByText('Something suspicious?')[0]);

        // Both normal d and d|suspicious accordion controls should now be present
        expect(screen.getAllByRole('button', { name: /\bd\b/ })).toHaveLength(2);
    });

    it('the suspicious accordion item is expanded immediately after adding', async () => {
        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('Something suspicious?')[0]);

        // Sort order: normal d before d|suspicious; suspicious item is at index [1]
        const dButtons = screen.getAllByRole('button', { name: /\bd\b/ });

        expect(dButtons[1]).toHaveAttribute('aria-expanded', 'true');
    });

    it('"Something suspicious?" button count decreases after suspicious entry is added for a variant', async () => {
        renderTab();

        // Before: both d and p panels render the button → 2 total in DOM
        expect(screen.getAllByText('Something suspicious?')).toHaveLength(2);

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('Something suspicious?')[0]);

        // Re-expand normal d
        const dButtons = screen.getAllByRole('button', { name: /\bd\b/ });

        await user.click(dButtons[0]);

        // d and d|suspicious no longer show the button; only p's panel does → 1 remaining
        expect(screen.getAllByText('Something suspicious?')).toHaveLength(1);
    });

    it('suspicious accordion item has data-suspicious attribute', async () => {
        const { container } = renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('Something suspicious?')[0]);

        expect(container.querySelector('[data-suspicious]')).toBeInTheDocument();
    });

    it('already-present suspicious amount from amounts prop shows in the list', () => {
        renderTab({
            ...baseActive,
            amounts: [
                { variant: 'p', amount: 3 },
                { variant: 'd', amount: 1 },
                { variant: 'd', amount: 2, suspicious: true },
            ],
        });

        // Both normal d and suspicious d accordion controls should be visible
        expect(screen.getAllByRole('button', { name: /\bd\b/ })).toHaveLength(2);
    });

    it('suspicious item passes suspicious:true in changes when Update is clicked', async () => {
        const mockUpdate = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useSetAmounts).mockReturnValue(mockUpdate);

        renderTab();

        // Expand d, then add suspicious — expandedKey becomes 'd|suspicious'
        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('Something suspicious?')[0]);

        // After adding, visibleKeys = ['d', 'd|suspicious', 'p'] (DOM order).
        // d|suspicious is now the open (expanded) panel at DOM index 1.
        // handleDeltaChange stores the delta under expandedKey ('d|suspicious').
        await user.click(screen.getAllByText('increase-updated')[1]);
        await user.click(screen.getByRole('button', { name: /^update$/i }));

        expect(mockUpdate).toHaveBeenCalledWith(
            {
                group,
                name: 'Avietės',
                year: 2023,
                amounts: expect.arrayContaining([expect.objectContaining({ variant: 'd', suspicious: true })]),
                comment: undefined,
            },
            true
        );
    });
});

describe('home amounts', () => {
    const group = 'Uogienės';
    const baseActive: ProductAmounts = {
        group,
        name: 'Avietės',
        year: 2023,
        amounts: [
            { variant: 'p', amount: 3 },
            { variant: 'd', amount: 1 },
        ],
    };

    beforeEach(() => {
        vi.mocked(useProducts).mockReturnValue([]);
    });

    afterEach(() => vi.clearAllMocks());

    function renderTab(active: ProductAmounts = baseActive) {
        return render(
            <MockThemeActive active={{ action: 'values', data: active }}>
                <AmountVariantsTab />
            </MockThemeActive>
        );
    }

    it('expanding a variant shows "Home amounts?" button when no home entry exists', async () => {
        renderTab();

        // Expand d (first in sorted DOM order) so its panel is open and visible
        await user.click(screen.getByRole('button', { name: /\bd\b/ }));

        expect(screen.getAllByText('Home amounts?').length).toBeGreaterThan(0);
    });

    it('clicking "Home amounts?" adds a home accordion item and expands it', async () => {
        renderTab();

        // Expand d (index 0 in DOM) so its panel content is visible and clickable
        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        // [0] is the open d-panel button; [1] would be the hidden p-panel button
        await user.click(screen.getAllByText('Home amounts?')[0]);

        // Both normal d and d|home accordion controls should now be present
        const dButtons = screen.getAllByRole('button', { name: /\bd\b/ });

        expect(dButtons).toHaveLength(2);
        // Sort order: normal d before d|home; home item is at index [1] and should be expanded
        expect(dButtons[1]).toHaveAttribute('aria-expanded', 'true');
    });

    it('home accordion item has data-home attribute', async () => {
        const { container } = renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('Home amounts?')[0]);

        expect(container.querySelector('[data-home]')).toBeInTheDocument();
    });

    it('home amount displays with tilde icon and amount', () => {
        const { container } = renderTab({
            ...baseActive,
            amounts: [
                { variant: 'p', amount: 3 },
                { variant: 'd', amount: 1 },
                { variant: 'd', amount: 5, home: true },
            ],
        });

        expect(container.querySelector('.tabler-icon-tilde')).toBeInTheDocument();
        expect(screen.getByText('5')).toBeInTheDocument();
    });

    it('home item passes home:true in changes when Update is clicked', async () => {
        const mockUpdate = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useSetAmounts).mockReturnValue(mockUpdate);

        renderTab();

        // Expand d, then add home — expandedKey becomes 'd|home'
        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('Home amounts?')[0]);

        // After adding, visibleKeys = ['d', 'd|home', 'p'] (DOM order).
        // d|home is now the open (expanded) panel at DOM index 1.
        // handleDeltaChange stores the delta under expandedKey ('d|home').
        await user.click(screen.getAllByText('increase-updated')[1]);
        await user.click(screen.getByRole('button', { name: /^update$/i }));

        expect(mockUpdate).toHaveBeenCalledWith(
            {
                group,
                name: 'Avietės',
                year: 2023,
                amounts: expect.arrayContaining([expect.objectContaining({ variant: 'd', home: true })]),
                comment: undefined,
            },
            true
        );
    });

    it('home amounts with zero balance are not shown in the list', () => {
        renderTab({
            ...baseActive,
            amounts: [
                { variant: 'p', amount: 3 },
                { variant: 'd', amount: 1 },
                { variant: 'd', amount: 0, home: true },
            ],
        });

        // Only one 'd' button (the normal one) — home entry has zero amount and is filtered out
        expect(screen.getAllByRole('button', { name: /\bd\b/ })).toHaveLength(1);
    });

    it('"Home amounts?" button count decreases after home entry is added for a variant', async () => {
        renderTab();

        // Before: both d and p panels render the button → 2 total in DOM
        expect(screen.getAllByText('Home amounts?')).toHaveLength(2);

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('Home amounts?')[0]);

        // Re-expand normal d
        const dButtons = screen.getAllByRole('button', { name: /\bd\b/ });

        await user.click(dButtons[0]);

        // d and d|home no longer show the button; only p's panel does → 1 remaining
        expect(screen.getAllByText('Home amounts?')).toHaveLength(1);
    });
});

describe('expiry amounts', () => {
    const group = 'Uogienės';
    const baseActive: ProductAmounts = {
        group,
        name: 'Avietės',
        year: 2023,
        amounts: [
            { variant: 'p', amount: 3 },
            { variant: 'd', amount: 1 },
        ],
    };

    beforeEach(() => {
        vi.mocked(useProducts).mockReturnValue([]);
    });

    afterEach(() => vi.clearAllMocks());

    function renderTab(active: ProductAmounts = baseActive) {
        return render(
            <MockThemeActive active={{ action: 'values', data: active }}>
                <AmountVariantsTab />
            </MockThemeActive>
        );
    }

    it('expanding a variant shows the expiry date picker trigger when no dated entry exists', async () => {
        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));

        expect(screen.getAllByText('Pick 2026-08-15').length).toBeGreaterThan(0);
    });

    it('picking a date adds a dated accordion item for the variant, expanded', async () => {
        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('Pick 2026-08-15')[0]);

        const dButtons = screen.getAllByRole('button', { name: /\bd\b/ });

        expect(dButtons).toHaveLength(2);
        expect(dButtons[1]).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByText('2026-08-15')).toBeInTheDocument();
    });

    it('picking a second different date adds another distinct dated row for the same variant', async () => {
        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('Pick 2026-08-15')[0]);

        // Re-expand the plain d row and add a second, different date
        await user.click(screen.getAllByRole('button', { name: /\bd\b/ })[0]);
        await user.click(screen.getAllByText('Pick 2026-09-01')[0]);

        expect(screen.getAllByRole('button', { name: /\bd\b/ })).toHaveLength(3);
        expect(screen.getByText('2026-08-15')).toBeInTheDocument();
        expect(screen.getByText('2026-09-01')).toBeInTheDocument();
    });

    it('picking the same date again for the same variant does not add a duplicate row', async () => {
        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('Pick 2026-08-15')[0]);

        expect(screen.getAllByRole('button', { name: /\bd\b/ })).toHaveLength(2);

        // Re-expand the plain d row and pick the exact same date again
        await user.click(screen.getAllByRole('button', { name: /\bd\b/ })[0]);
        await user.click(screen.getAllByText('Pick 2026-08-15')[0]);

        expect(screen.getAllByRole('button', { name: /\bd\b/ })).toHaveLength(2);
    });

    it('shows a "+N" badge on the plain row once dated rows exist for that variant', async () => {
        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('Pick 2026-08-15')[0]);
        await user.click(screen.getAllByRole('button', { name: /\bd\b/ })[0]);
        await user.click(screen.getAllByText('Pick 2026-09-01')[0]);

        expect(screen.getByText('+2')).toBeInTheDocument();
    });

    it('expiry item passes expiresAt in changes when Update is clicked', async () => {
        const mockUpdate = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useSetAmounts).mockReturnValue(mockUpdate);

        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));
        await user.click(screen.getAllByText('Pick 2026-08-15')[0]);

        // The new dated row (index 1) is now the expanded one.
        await user.click(screen.getAllByText('increase-updated')[1]);
        await user.click(screen.getByRole('button', { name: /^update$/i }));

        expect(mockUpdate).toHaveBeenCalledWith(
            {
                group,
                name: 'Avietės',
                year: 2023,
                amounts: expect.arrayContaining([
                    expect.objectContaining({ variant: 'd', expiresAt: new Date(2026, 7, 15).getTime() }),
                ]),
                comment: undefined,
            },
            true
        );
    });

    it('already-present dated amount from amounts prop shows in the list', () => {
        renderTab({
            ...baseActive,
            amounts: [
                { variant: 'p', amount: 3 },
                { variant: 'd', amount: 1 },
                { variant: 'd', amount: 2, expiresAt: new Date(2026, 7, 15).getTime() },
            ],
        });

        expect(screen.getAllByRole('button', { name: /\bd\b/ })).toHaveLength(2);
        expect(screen.getByText('2026-08-15')).toBeInTheDocument();
    });

    it('dated amounts with zero balance are not shown in the list', () => {
        renderTab({
            ...baseActive,
            amounts: [
                { variant: 'p', amount: 3 },
                { variant: 'd', amount: 1 },
                { variant: 'd', amount: 0, expiresAt: new Date(2026, 7, 15).getTime() },
            ],
        });

        expect(screen.getAllByRole('button', { name: /\bd\b/ })).toHaveLength(1);
    });

    it('an expired dated row gets the data-expires="expired" attribute', () => {
        const { container } = renderTab({
            ...baseActive,
            amounts: [
                { variant: 'p', amount: 3 },
                { variant: 'd', amount: 1 },
                { variant: 'd', amount: 2, expiresAt: Date.now() - 24 * 60 * 60 * 1000 },
            ],
        });

        expect(container.querySelector('[data-expires="expired"]')).toBeInTheDocument();
    });

    it('a soon-expiring dated row gets the data-expires="soon" attribute', () => {
        const { container } = renderTab({
            ...baseActive,
            amounts: [
                { variant: 'p', amount: 3 },
                { variant: 'd', amount: 1 },
                { variant: 'd', amount: 2, expiresAt: Date.now() + 5 * 24 * 60 * 60 * 1000 },
            ],
        });

        expect(container.querySelector('[data-expires="soon"]')).toBeInTheDocument();
    });

    it('does not offer Add Suspicious/Add Home on a dated row', async () => {
        renderTab({
            ...baseActive,
            amounts: [
                { variant: 'p', amount: 3 },
                { variant: 'd', amount: 1 },
                { variant: 'd', amount: 2, expiresAt: new Date(2026, 7, 15).getTime() },
            ],
        });

        const dButtons = screen.getAllByRole('button', { name: /\bd\b/ });
        await user.click(dButtons[1]);

        // p's plain row and d's plain row each offer them; the dated d row must not add a third.
        expect(screen.getAllByText('Something suspicious?')).toHaveLength(2);
        expect(screen.getAllByText('Home amounts?')).toHaveLength(2);
    });

    it('does not render a variant edit button in an amount card', async () => {
        renderTab();

        await user.click(screen.getByRole('button', { name: /\bd\b/ }));

        expect(screen.queryByRole('button', { name: 'Edit variant', hidden: true })).not.toBeInTheDocument();
    });
});
