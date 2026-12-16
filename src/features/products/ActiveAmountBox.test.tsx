import { render, screen } from '@testing-library/react';
import user from '@testing-library/user-event';
import { MockThemeActive } from '@tests/MockThemeActive';

import React from 'react';

import { ActiveAmountBox } from '~/features/products/ActiveAmountBox';
import { useDeleteProduct } from '~/features/products/hooks/useDeleteProduct';
import { useGroups } from '~/store/groups';
import { useProducts } from '~/store/products';

vi.mock(import('~/features/products/AmountBox'), (): any => ({
    AmountBox: ({ opened, annual, photo, title, onClose, onAfterClose, onEdit, trapFocus }: any) =>
        opened ? (
            <dialog open aria-label="Value box" data-annual={annual} data-photo={photo} data-trap-focus={trapFocus}>
                {title}
                <button type="button" onClick={() => onClose()}>
                    Close
                </button>
                <button type="button" onClick={onAfterClose}>
                    After close
                </button>
                <button type="button" onClick={onEdit}>
                    Edit
                </button>
            </dialog>
        ) : null,
}));
vi.mock(import('~/features/products/ProductBox'), (): any => ({
    ProductBox: ({ opened, id, group, name, parent, image, expiryToleranceDays, onClose, onDelete, trapFocus }: any) =>
        opened ? (
            <dialog
                open
                aria-label="Product box"
                data-group={group}
                data-name={name}
                data-parent={parent}
                data-expiry-tolerance-days={expiryToleranceDays}
                data-trap-focus={trapFocus}
            >
                {image}
                <button type="button" onClick={() => onClose()}>
                    Cancel edit
                </button>
                <button type="button" onClick={() => onClose('Uogienės', 'Serbentai', id)}>
                    Save renamed
                </button>
                <button type="button" onClick={() => onClose(group, name)}>
                    Save unchanged
                </button>
                <button type="button" onClick={onDelete}>
                    Delete
                </button>
            </dialog>
        ) : null,
}));
vi.mock(import('~/store/products/useProducts'), () => ({
    useProducts: vi.fn().mockReturnValue([]),
}));

vi.mock(import('~/store/groups/useGroups'), () => ({
    useGroups: vi.fn().mockReturnValue([]),
}));
vi.mock(import('~/features/products/hooks/useDeleteProduct'), () => ({
    useDeleteProduct: vi.fn(() => vi.fn().mockResolvedValue(undefined)),
}));

describe('<ActiveAmountBox>', () => {
    const mockSetActive = vi.fn();
    const data = { group: 'Test', name: 'Item', year: 2024 };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useProducts).mockReturnValue([]);
        vi.mocked(useGroups).mockReturnValue([]);
    });

    it('renders closed when no active content', () => {
        render(
            <MockThemeActive>
                <ActiveAmountBox />
            </MockThemeActive>
        );

        expect(screen.queryByRole('dialog', { name: 'Value box' })).not.toBeInTheDocument();
    });

    it('renders closed when action is not values', () => {
        render(
            <MockThemeActive active={{ action: 'update', data }}>
                <ActiveAmountBox />
            </MockThemeActive>
        );

        expect(screen.queryByRole('dialog', { name: 'Value box' })).not.toBeInTheDocument();
    });

    it('renders opened when action is values and data exists', () => {
        render(
            <MockThemeActive active={{ action: 'values', data }}>
                <ActiveAmountBox />
            </MockThemeActive>
        );

        expect(screen.getByRole('dialog', { name: 'Value box' })).toHaveAttribute('data-trap-focus', 'true');
    });

    it('passes the active data photo through to AmountBox', () => {
        render(
            <MockThemeActive active={{ action: 'values', data: { ...data, photo: '/images/ab/cd/photo.png' } }}>
                <ActiveAmountBox />
            </MockThemeActive>
        );

        expect(screen.getByRole('dialog', { name: 'Value box' })).toHaveAttribute(
            'data-photo',
            '/images/ab/cd/photo.png'
        );
    });

    it('calls setActive with data on close', async () => {
        render(
            <MockThemeActive active={{ action: 'values', data }} setActive={mockSetActive}>
                <ActiveAmountBox />
            </MockThemeActive>
        );

        await user.click(screen.getByRole('button', { name: 'Close' }));

        expect(mockSetActive).toHaveBeenCalledWith({ data });
    });

    it('calls setActive without data on after close', async () => {
        render(
            <MockThemeActive active={{ action: 'values', data }} setActive={mockSetActive}>
                <ActiveAmountBox />
            </MockThemeActive>
        );

        await user.click(screen.getByRole('button', { name: 'After close' }));

        expect(mockSetActive).toHaveBeenCalledWith();
    });

    describe('edit', () => {
        it('opens ProductBox with group, name and image, without closing the amounts card', async () => {
            render(
                <MockThemeActive
                    active={{ action: 'values', data: { ...data, image: '/images/ab/cd/product.png' } }}
                    setActive={mockSetActive}
                >
                    <ActiveAmountBox />
                </MockThemeActive>
            );

            await user.click(screen.getByRole('button', { name: 'Edit' }));

            const productDialog = screen.getByRole('dialog', { name: 'Product box' });

            expect(productDialog).toHaveAttribute('data-group', data.group);
            expect(productDialog).toHaveAttribute('data-name', data.name);
            expect(productDialog).toHaveTextContent('/images/ab/cd/product.png');
            // The amounts card itself never closed - both dialogs are open at once.
            expect(screen.getByRole('dialog', { name: 'Value box' })).toHaveAttribute('data-trap-focus', 'false');
            expect(mockSetActive).not.toHaveBeenCalled();
        });

        it('includes the product metadata looked up from the products list', async () => {
            vi.mocked(useProducts).mockReturnValue([
                { group: data.group, name: data.name, parent: 'Parent product', expiryToleranceDays: 365 },
            ]);

            render(
                <MockThemeActive active={{ action: 'values', data }} setActive={mockSetActive}>
                    <ActiveAmountBox />
                </MockThemeActive>
            );

            await user.click(screen.getByRole('button', { name: 'Edit' }));

            expect(screen.getByRole('dialog', { name: 'Product box' })).toHaveAttribute(
                'data-parent',
                'Parent product'
            );
            expect(screen.getByRole('dialog', { name: 'Product box' })).toHaveAttribute(
                'data-expiry-tolerance-days',
                '365'
            );
        });

        it('closes ProductBox without touching the shared active store when cancelled', async () => {
            render(
                <MockThemeActive active={{ action: 'values', data }} setActive={mockSetActive}>
                    <ActiveAmountBox />
                </MockThemeActive>
            );

            await user.click(screen.getByRole('button', { name: 'Edit' }));
            await user.click(screen.getByRole('button', { name: 'Cancel edit' }));

            expect(screen.queryByRole('dialog', { name: 'Product box' })).not.toBeInTheDocument();
            expect(screen.getByRole('dialog', { name: 'Value box' })).toHaveAttribute('data-trap-focus', 'true');
            expect(mockSetActive).not.toHaveBeenCalled();
        });

        it('does not touch the shared active store when saved with the same group/name', async () => {
            render(
                <MockThemeActive active={{ action: 'values', data }} setActive={mockSetActive}>
                    <ActiveAmountBox />
                </MockThemeActive>
            );

            await user.click(screen.getByRole('button', { name: 'Edit' }));
            await user.click(screen.getByRole('button', { name: 'Save unchanged' }));

            expect(mockSetActive).toHaveBeenCalledWith({ action: 'values', data });
        });

        it('points the amounts card at the new group/name after a rename', async () => {
            render(
                <MockThemeActive active={{ action: 'values', data }} setActive={mockSetActive}>
                    <ActiveAmountBox />
                </MockThemeActive>
            );

            await user.click(screen.getByRole('button', { name: 'Edit' }));
            await user.click(screen.getByRole('button', { name: 'Save renamed' }));

            expect(mockSetActive).toHaveBeenCalledWith({
                action: 'values',
                data: { ...data, group: 'Uogienės', name: 'Serbentai' },
            });
        });

        it('edits the open product by ID even after another product takes its old name', async () => {
            const productId = '000000000000000000000001';
            const groupId = '000000000000000000000002';
            const selected = { ...data, productId };
            vi.mocked(useProducts).mockReturnValue([
                { group: data.group, name: data.name, id: '000000000000000000000003' },
                { group: 'Moved', name: 'Renamed', id: productId, groupId },
            ]);
            vi.mocked(useGroups).mockReturnValue([{ id: groupId, group: 'Moved', order: 0, annual: true }]);

            render(
                <MockThemeActive active={{ action: 'values', data: selected }} setActive={mockSetActive}>
                    <ActiveAmountBox />
                </MockThemeActive>
            );

            expect(screen.getByRole('dialog', { name: 'Value box' })).toHaveAttribute('data-annual', 'true');

            await user.click(screen.getByRole('button', { name: 'Edit' }));

            expect(screen.getByRole('dialog', { name: 'Product box' })).toHaveAttribute('data-name', 'Renamed');

            await user.click(screen.getByRole('button', { name: 'Save renamed' }));

            expect(mockSetActive).toHaveBeenCalledWith({
                action: 'values',
                data: { ...selected, group: 'Uogienės', name: 'Serbentai' },
            });
        });

        it('does not open the editor for a replacement after the selected product is archived', async () => {
            vi.mocked(useProducts).mockReturnValue([
                { group: data.group, name: data.name, id: '000000000000000000000002' },
            ]);

            render(
                <MockThemeActive
                    active={{ action: 'values', data: { ...data, productId: '000000000000000000000001' } }}
                    setActive={mockSetActive}
                >
                    <ActiveAmountBox />
                </MockThemeActive>
            );

            await user.click(screen.getByRole('button', { name: 'Edit' }));

            expect(screen.queryByRole('dialog', { name: 'Product box' })).not.toBeInTheDocument();
        });

        it('renders refreshed product name and images from the products list', async () => {
            vi.mocked(useProducts).mockReturnValue([
                {
                    group: data.group,
                    name: data.name,
                    image: '/images/new-icon.png',
                    photo: '/images/new-photo.png',
                },
            ]);

            render(
                <MockThemeActive
                    active={{
                        action: 'values',
                        data: { ...data, image: '/images/old-icon.png', photo: '/images/old-photo.png' },
                    }}
                    setActive={mockSetActive}
                >
                    <ActiveAmountBox />
                </MockThemeActive>
            );

            const amountsDialog = screen.getByRole('dialog', { name: 'Value box' });

            expect(amountsDialog).toHaveAttribute('data-photo', '/images/new-photo.png');
            expect(screen.queryByRole('img', { name: data.name })).not.toBeInTheDocument();

            await user.click(screen.getByRole('button', { name: 'Edit' }));

            expect(screen.getByRole('dialog', { name: 'Product box' })).toHaveTextContent('/images/new-icon.png');
        });
    });

    describe('delete', () => {
        it('opens the remove confirmation without closing the amounts card', async () => {
            render(
                <MockThemeActive active={{ action: 'values', data }} setActive={mockSetActive}>
                    <ActiveAmountBox />
                </MockThemeActive>
            );

            await user.click(screen.getByRole('button', { name: 'Edit' }));
            await user.click(screen.getByRole('button', { name: 'Delete' }));

            expect(screen.getByRole('alertdialog')).toBeInTheDocument();
            expect(screen.getByRole('dialog', { name: 'Value box' })).toHaveAttribute('data-trap-focus', 'false');
            expect(screen.getByRole('dialog', { name: 'Product box' })).toHaveAttribute('data-trap-focus', 'false');
            expect(mockSetActive).not.toHaveBeenCalled();
        });

        it('closes the confirmation without deleting or touching active state when cancelled', async () => {
            const deleteProduct = vi.fn().mockResolvedValue(undefined);
            vi.mocked(useDeleteProduct).mockReturnValue(deleteProduct);

            render(
                <MockThemeActive active={{ action: 'values', data }} setActive={mockSetActive}>
                    <ActiveAmountBox />
                </MockThemeActive>
            );

            await user.click(screen.getByRole('button', { name: 'Edit' }));
            await user.click(screen.getByRole('button', { name: 'Delete' }));
            await user.click(screen.getByRole('button', { name: 'Cancel' }));

            expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
            expect(screen.getByRole('dialog', { name: 'Value box' })).toBeInTheDocument();
            expect(deleteProduct).not.toHaveBeenCalled();
            expect(mockSetActive).not.toHaveBeenCalled();
        });

        it('deletes the product and closes the amounts card when confirmed', async () => {
            const deleteProduct = vi.fn().mockResolvedValue(undefined);
            vi.mocked(useDeleteProduct).mockReturnValue(deleteProduct);

            render(
                <MockThemeActive active={{ action: 'values', data }} setActive={mockSetActive}>
                    <ActiveAmountBox />
                </MockThemeActive>
            );

            await user.click(screen.getByRole('button', { name: 'Edit' }));
            await user.click(screen.getByRole('button', { name: 'Delete' }));
            await user.click(screen.getByRole('button', { name: 'Remove' }));

            expect(deleteProduct).toHaveBeenCalledWith({ group: data.group, name: data.name });
            expect(mockSetActive).toHaveBeenCalledWith({ data });
        });
    });
});
