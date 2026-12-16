import { render, screen, waitFor } from '@testing-library/react';
import user from '@testing-library/user-event';
import { MockTheme } from '@tests/MockTheme';

import React from 'react';

import { useTransferAmounts } from '~/features/products/hooks/useTransferAmounts';
import { SchemaError } from '~/schema';
import { useGroups } from '~/store/groups';
import { useProducts } from '~/store/products';
import { MoveVariantsBox } from './MoveVariantsBox';

vi.mock(import('~/store/groups/useGroups'));
vi.mock(import('~/store/products/useProducts'));
vi.mock(import('~/features/products/hooks/useTransferAmounts'));
vi.mock(import('~/features/products/ProductBox'), () => ({
    ProductBox: ({ opened, onClose }: { opened: boolean; onClose: (group?: string, name?: string) => void }) =>
        opened ? <button onClick={() => onClose('Kita', 'Naujas')}>Save new product</button> : null,
}));

describe('<MoveVariantsBox>', () => {
    const transfer = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    const onMoved = vi.fn();
    const amounts = [{ variant: 'stiklainis', amount: 2 }];

    beforeEach(() => {
        vi.mocked(useGroups).mockReturnValue([
            { group: 'Šaltinis', order: 0 },
            { group: 'Kita', order: 1 },
            { group: 'Tuščia', order: 2 },
        ]);
        vi.mocked(useProducts).mockReturnValue([
            { group: 'Šaltinis', name: 'Pradinis' },
            { group: 'Šaltinis', name: 'Tikslas' },
            { group: 'Šaltinis', name: 'Vaikas', parent: 'Tikslas' },
            { group: 'Kita', name: 'Naujas' },
        ]);
        vi.mocked(useTransferAmounts).mockReturnValue(transfer);
    });

    afterEach(() => vi.clearAllMocks());

    const renderBox = (stockChanged = false) =>
        render(
            <MockTheme>
                <MoveVariantsBox
                    group="Šaltinis"
                    name="Pradinis"
                    year={24}
                    amounts={amounts}
                    stockChanged={stockChanged}
                    onCancel={onCancel}
                    onMoved={onMoved}
                />
            </MockTheme>
        );

    it('offers other products in their hierarchy and excludes the source product', async () => {
        renderBox();
        await user.click(screen.getByRole('combobox', { name: 'Move to' }));

        expect(screen.queryByText('Pradinis')).not.toBeInTheDocument();
        expect(screen.getByText('Tikslas')).toBeInTheDocument();
        expect(screen.getByText('Vaikas')).toBeInTheDocument();
        expect(screen.queryByText('Tuščia')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled();
    });

    it('transfers selected amounts to another product and reports completion', async () => {
        renderBox();
        await user.click(screen.getByRole('combobox', { name: 'Move to' }));
        await user.click(screen.getByText('Tikslas'));
        await user.click(screen.getByRole('button', { name: 'Move' }));

        await waitFor(() =>
            expect(transfer).toHaveBeenCalledWith({
                group: 'Šaltinis',
                name: 'Pradinis',
                year: 24,
                targetGroup: 'Šaltinis',
                targetName: 'Tikslas',
                amounts,
            })
        );

        expect(onMoved).toHaveBeenCalledExactlyOnceWith();
    });

    it('keeps the selected destination through a rename and recreation under its old name', async () => {
        const source = { group: 'Šaltinis', name: 'Pradinis', id: '000000000000000000000001' };
        const original = { group: 'Šaltinis', name: 'Tikslas', id: '000000000000000000000002' };
        vi.mocked(useProducts).mockReturnValue([source, original]);
        const dialog = () => (
            <MockTheme>
                <MoveVariantsBox
                    group={source.group}
                    name={source.name}
                    productId={source.id}
                    year={24}
                    amounts={amounts}
                    onCancel={onCancel}
                    onMoved={onMoved}
                />
            </MockTheme>
        );
        const { rerender } = render(dialog());
        await user.click(screen.getByRole('combobox', { name: 'Move to' }));
        await user.click(screen.getByText(original.name));

        vi.mocked(useProducts).mockReturnValue([
            source,
            { ...original, name: 'Pervadintas' },
            { ...original, id: '000000000000000000000003' },
        ]);
        rerender(dialog());
        await user.click(screen.getByRole('button', { name: 'Move' }));

        expect(transfer).toHaveBeenCalledWith(
            expect.objectContaining({ productId: source.id, targetProductId: original.id, targetName: 'Pervadintas' })
        );
    });

    it('warns when moving to another group and supports creating the destination', async () => {
        renderBox();
        await user.click(screen.getByRole('combobox', { name: 'Move to' }));
        await user.click(screen.getByText('New product'));
        await user.click(screen.getByRole('button', { name: 'Save new product' }));

        expect(screen.getByText(/Variants will be copied to/)).toHaveTextContent('Kita');

        await user.click(screen.getByRole('button', { name: 'Move' }));
        await waitFor(() =>
            expect(transfer).toHaveBeenCalledWith({
                group: 'Šaltinis',
                name: 'Pradinis',
                year: 24,
                targetGroup: 'Kita',
                targetName: 'Naujas',
                amounts,
            })
        );
    });

    it('cancels without transferring', async () => {
        renderBox();
        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        expect(onCancel).toHaveBeenCalledExactlyOnceWith();
        expect(transfer).not.toHaveBeenCalled();
    });

    it('retains the selected destination and explains a concurrent transfer conflict', async () => {
        transfer.mockRejectedValueOnce(new Error(SchemaError.ConcurrentEdit));
        renderBox();
        await user.click(screen.getByRole('combobox', { name: 'Move to' }));
        await user.click(screen.getByText('Tikslas'));
        await user.click(screen.getByRole('button', { name: 'Move' }));

        expect(screen.getByRole('combobox', { name: 'Move to' })).toHaveValue('Tikslas');
        expect(screen.getByRole('alert')).toHaveTextContent(SchemaError.ConcurrentEdit);
        expect(onMoved).not.toHaveBeenCalled();
    });

    it('does not submit a selection whose stock is no longer available', async () => {
        renderBox(true);
        await user.click(screen.getByRole('combobox', { name: 'Move to' }));
        await user.click(screen.getByText('Tikslas'));

        expect(screen.getByRole('alert')).toHaveTextContent('Cancel and select the variants again');
        expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled();
        expect(transfer).not.toHaveBeenCalled();
    });
});
