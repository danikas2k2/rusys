import { render, screen, within } from '@testing-library/react';
import { getGroupsFixture, getVariantsFixture } from '@tests/fixtures';
import { MockApp } from '@tests/MockApp';
import { MockData } from '@tests/MockData';
import { MockTheme } from '@tests/MockTheme';

import type { UniqueIdentifier } from '@dnd-kit/core';
import type React from 'react';

import { DraggableContent } from '~/components/common/DraggableContent';
import { useReorderHandler } from '~/components/hooks/useReorderHandler';
import { useGroupFilter } from '~/features/filters/GroupFilterContext';
import { useQuickFilterPredicate } from '~/features/filters/hooks/useQuickFilterPredicate';
import { useQuickFilter } from '~/features/filters/QuickFilterContext';
import { useGetVariants } from '~/features/variants/hooks/useGetVariants';
import { useReorderVariants } from '~/features/variants/hooks/useReorderVariants';
import { useVariantsHasData } from '~/features/variants/hooks/useVariantsHasData';
import { VariantsTable } from '~/features/variants/VariantsTable';
import type { Variant } from '~/schema';
import { useGroups } from '~/store/groups';
import { useVariants } from '~/store/variants';

vi.mock(import('~/store/years/useYears'));
vi.mock(import('~/store/groups/useGroups'));
vi.mock(import('~/store/variants/useVariants'));
vi.mock(import('~/features/variants/hooks/useReorderVariants'));
vi.mock(import('~/components/hooks/useReorderHandler'));
vi.mock(import('~/features/variants/hooks/useVariantsHasData'));
vi.mock(import('~/features/variants/hooks/useGetVariants'));
vi.mock(import('~/components/common/LoadableContent'), () => ({
    LoadableContent: ({ children }: React.PropsWithChildren) => <>{children}</>,
}));
vi.mock(import('~/features/filters/GroupFilterContext'), () => ({
    useGroupFilter: vi.fn(),
}));
vi.mock(import('~/features/filters/hooks/useQuickFilterPredicate'), () => ({
    useQuickFilterPredicate: vi.fn(),
}));
vi.mock(import('~/features/filters/QuickFilterContext'), () => ({
    useQuickFilter: vi.fn(),
}));

vi.mock(import('~/components/common/DraggableContent'), () => ({
    DraggableContent: vi.fn(({ children }: any) => <>{children}</>),
}));

vi.mock(import('~/components/table/DragOverlayTable'), () => ({
    DragOverlayTable: vi.fn(({ children }: any) => (
        <table aria-label="Drag overlay">
            <tbody>{children}</tbody>
        </table>
    )),
}));

vi.mock(import('~/features/variants/VariantsRow'), () => ({
    VariantsRow: vi.fn(({ variant, hidden, dragDisabled }: any) => (
        <tr
            data-group={variant.group}
            data-variant={variant.variant}
            data-hidden={String(hidden ?? false)}
            aria-disabled={dragDisabled ?? false}
        >
            <td aria-label="blank" />
            <td>{variant.variant}</td>
            <td>{variant.suffix ?? ''}</td>
        </tr>
    )),
}));

describe('<VariantsTable>', () => {
    const allVariants: Variant[] = getVariantsFixture();
    const uogienesVariants = allVariants.filter((v) => v.group === 'Uogienės');
    const mockOnDragEnd = vi.fn();
    const mockGetVariants = vi.fn().mockResolvedValue(undefined);

    beforeEach(() => {
        vi.mocked(useVariants).mockReturnValue(allVariants);
        vi.mocked(useGroups).mockReturnValue(getGroupsFixture());
        vi.mocked(useGroupFilter).mockReturnValue(['Uogienės', vi.fn()]);
        vi.mocked(useQuickFilter).mockReturnValue(['', vi.fn()]);
        vi.mocked(useQuickFilterPredicate).mockReturnValue(() => true);
        vi.mocked(useVariantsHasData).mockReturnValue(true);
        vi.mocked(useGetVariants).mockReturnValue(mockGetVariants);
        vi.mocked(useReorderHandler).mockReturnValue({
            items: uogienesVariants,
            reordering: false,
            onDragEnd: mockOnDragEnd,
        });
    });

    afterEach(() => vi.clearAllMocks());

    it('renders only the selected group variants, without group headings', () => {
        render(
            <MockTheme>
                <MockData>
                    <VariantsTable />
                </MockData>
            </MockTheme>
        );

        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByRole('table')).toBeInTheDocument();

        const rows = screen.getAllByRole('row');

        expect(within(rows[0]).getAllByRole('columnheader')).toHaveListWithTextContent(['', 'Variant', 'Suffix']);

        const dataRows = rows.slice(1);

        expect(dataRows).toHaveLength(uogienesVariants.length);

        dataRows.forEach((row, index) => {
            expect(within(row).getAllByRole('cell')).toHaveListWithTextContent([
                '',
                uogienesVariants[index]!.variant,
                uogienesVariants[index]!.suffix ?? '',
            ]);
        });
    });

    it('passes only the selected group variants to useReorderHandler', () => {
        render(
            <MockTheme>
                <MockData>
                    <VariantsTable />
                </MockData>
            </MockTheme>
        );

        const callArgs = vi.mocked(useReorderHandler).mock.calls[0]![0];

        expect(callArgs.items).toHaveLength(uogienesVariants.length);
        expect((callArgs.items as Variant[]).every((v) => v.group === 'Uogienės')).toBe(true);
    });

    it('re-filters when the selected group changes', () => {
        const darzovesVariants = allVariants.filter((v) => v.group === 'Daržovės');
        vi.mocked(useGroupFilter).mockReturnValue(['Daržovės', vi.fn()]);

        render(
            <MockTheme>
                <MockData>
                    <VariantsTable />
                </MockData>
            </MockTheme>
        );

        const callArgs = vi.mocked(useReorderHandler).mock.calls[0]![0];

        expect(callArgs.items).toHaveLength(darzovesVariants.length);
        expect((callArgs.items as Variant[]).every((v) => v.group === 'Daržovės')).toBe(true);
    });

    it('hides variants that do not match the quick filter', () => {
        vi.mocked(useQuickFilterPredicate).mockReturnValue((variant: string) => variant === 'p');

        render(
            <MockTheme>
                <MockData>
                    <VariantsTable />
                </MockData>
            </MockTheme>
        );

        const rows = screen.getAllByRole('row').slice(1);

        expect(rows.find((row) => row.dataset.variant === 'p')).toHaveAttribute('data-hidden', 'false');
        expect(rows.filter((row) => row.dataset.variant !== 'p').every((row) => row.dataset.hidden === 'true')).toBe(
            true
        );
    });

    it('disables every drag handle while the quick filter is active', () => {
        vi.mocked(useQuickFilter).mockReturnValue(['p', vi.fn()]);

        render(
            <MockTheme>
                <MockData>
                    <VariantsTable />
                </MockData>
            </MockTheme>
        );

        const rows = screen.getAllByRole('row').slice(1);

        expect(rows.every((row) => row.getAttribute('aria-disabled') === 'true')).toBe(true);
    });

    describe('handles drag and reorder', () => {
        it('does not call setActive before a drag starts', () => {
            const mockSetActive = vi.fn();
            const state = {
                groups: getGroupsFixture(),
                variants: getVariantsFixture(),
            };

            render(
                <MockApp state={state} setActive={mockSetActive}>
                    <VariantsTable />
                </MockApp>
            );

            expect(mockSetActive).not.toHaveBeenCalled();

            const table = screen.getByRole('table');

            expect(table).toBeInTheDocument();
        });

        it('clears the active content once a drag starts', () => {
            const mockSetActive = vi.fn();
            const state = {
                groups: getGroupsFixture(),
                variants: getVariantsFixture(),
            };

            render(
                <MockApp state={state} setActive={mockSetActive}>
                    <VariantsTable />
                </MockApp>
            );

            const { onDragStart } = vi.mocked(DraggableContent).mock.calls.at(-1)![0] as { onDragStart: () => void };

            onDragStart();

            expect(mockSetActive).toHaveBeenCalledWith();
        });

        it('configures useReorderHandler with correct callbacks', () => {
            const mockReorderVariants = vi.fn().mockResolvedValue(undefined);
            vi.mocked(useReorderVariants).mockReturnValue(mockReorderVariants);

            const state = {
                groups: getGroupsFixture(),
                variants: getVariantsFixture(),
            };

            render(
                <MockApp state={state}>
                    <VariantsTable />
                </MockApp>
            );

            expect(useReorderHandler).toHaveBeenCalledWith(expect.any(Object));

            const callArgs = vi.mocked(useReorderHandler).mock.calls[0][0];

            expect(callArgs).toHaveProperty('onReorder');
            expect(callArgs).toHaveProperty('equals');
            expect(callArgs).toHaveProperty('resolve');

            const { equals, resolve } = callArgs;

            expect(equals({ group: 'Uogienės', variant: 'p' }, { group: 'Uogienės', variant: 'p' })).toBe(true);
            expect(equals({ group: 'Uogienės', variant: 'p' }, { group: 'Uogienės', variant: 'd' })).toBe(false);
            expect(equals({ group: 'Uogienės', variant: 'p' }, { group: 'Daržovės', variant: 'p' })).toBe(false);

            expect(resolve('Uogienės:p')).toStrictEqual({ group: 'Uogienės', variant: 'p' });
            expect(resolve('Daržovės:d')).toStrictEqual({ group: 'Daržovės', variant: 'd' });
        });

        it('calls reorderVariants with correct parameters when onReorder is called', async () => {
            const mockReorderVariants = vi.fn().mockResolvedValue(undefined);
            vi.mocked(useReorderVariants).mockReturnValue(mockReorderVariants);

            const state = {
                groups: getGroupsFixture(),
                variants: getVariantsFixture(),
            };

            render(
                <MockApp state={state}>
                    <VariantsTable />
                </MockApp>
            );

            const callArgs = vi.mocked(useReorderHandler).mock.calls[0][0];
            const { onReorder } = callArgs;

            const reordered: Variant[] = [
                { group: 'Uogienės', variant: 'd', order: 0, suffix: 'D.' },
                { group: 'Uogienės', variant: 'p', order: 1, suffix: '' },
            ];

            await onReorder(reordered, { group: 'Uogienės', variant: 'd' });

            expect(mockReorderVariants).toHaveBeenCalledWith({ group: 'Uogienės', variants: { d: 0, p: 1 } });
        });

        it('resolves and submits variant and category IDs when reordering a current catalog', async () => {
            const reorder = vi.fn().mockResolvedValue(undefined);
            vi.mocked(useReorderVariants).mockReturnValue(reorder);
            const groupId = '000000000000000000000001';
            const first = { group: 'Uogienės', groupId, variant: 'd', order: 0, id: '000000000000000000000002' };
            const second = { ...first, variant: 'p', order: 1, id: '000000000000000000000003' };
            vi.mocked(useVariants).mockReturnValue([first, second]);

            render(
                <MockApp>
                    <VariantsTable />
                </MockApp>
            );

            const { resolve, onReorder } = vi.mocked(useReorderHandler).mock.calls[0][0];
            const reorderedVariant = resolve(second.id);

            expect(reorderedVariant).toMatchObject({ id: second.id, groupId });

            await onReorder([second, first], reorderedVariant);

            expect(reorder).toHaveBeenCalledExactlyOnceWith({
                group: 'Uogienės',
                groupId,
                byId: true,
                variants: { [second.id]: 0, [first.id]: 1 },
            });
        });
    });

    describe('renderDragOverlay', () => {
        let capturedRenderDragOverlay: ((activeId: UniqueIdentifier, columns: number[]) => React.ReactNode) | null =
            null;

        beforeEach(() => {
            capturedRenderDragOverlay = null;
            vi.mocked(DraggableContent).mockImplementation(({ renderDragOverlay, children }: any) => {
                capturedRenderDragOverlay = renderDragOverlay ?? null;
                return <>{children}</>;
            });
        });

        it('returns DragOverlayTable with VariantsRow when the variant is found by activeId', () => {
            render(
                <MockTheme>
                    <MockData>
                        <VariantsTable />
                    </MockData>
                </MockTheme>
            );

            expect(capturedRenderDragOverlay).not.toBeNull();

            // 'Uogienės:p' is the getId result for { group: 'Uogienės', variant: 'p' }
            const result = capturedRenderDragOverlay!('Uogienės:p', [100, 200, 300]);
            const { container } = render(<MockTheme>{result as React.ReactElement}</MockTheme>);

            const overlay = within(container).getByRole('table', { name: 'Drag overlay' });

            expect(overlay.querySelector('tr[data-variant="p"]')).toBeInTheDocument();
        });

        it('returns null when no variant matches the activeId', () => {
            render(
                <MockTheme>
                    <MockData>
                        <VariantsTable />
                    </MockData>
                </MockTheme>
            );

            expect(capturedRenderDragOverlay).not.toBeNull();

            const result = capturedRenderDragOverlay!('NonExistent:zzz', [100, 200]);

            expect(result).toBeNull();
        });
    });
});
