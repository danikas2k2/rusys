import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { getGroupsFixture, getProductsFixture, getVariantsFixture } from '@tests/fixtures';
import { MockThemeData } from '@tests/MockThemeData';

import type React from 'react';

import { GroupFilterWrapper } from '~/features/filters/GroupFilterContext';
import { useUpdateGroup } from '~/features/groups/hooks/useUpdateGroup';
import { useAddProduct } from '~/features/products/hooks/useAddProduct';
import { useEditProduct } from '~/features/products/hooks/useEditProduct';
import { useSetProductExpiryTolerance } from '~/features/products/hooks/useSetProductExpiryTolerance';
import { useSetProductImage } from '~/features/products/hooks/useSetProductImage';
import { useSetProductParent } from '~/features/products/hooks/useSetProductParent';
import { ProductBox } from '~/features/products/ProductBox';
import { uploadWithProgress } from '~/lib/utils/uploadWithProgress';
import { SchemaError } from '~/schema';
import { dropImageAction } from '~/server/actions/images';
import { expectNoA11yViolations } from '~/tests/accessibility';

vi.mock(import('~/server/actions/images'));
vi.mock(import('~/lib/utils/uploadWithProgress'));

vi.mock(import('~/features/products/hooks/useAddProduct'));
vi.mock(import('~/features/products/hooks/useDeleteProduct'));
vi.mock(import('~/features/products/hooks/useEditProduct'));
vi.mock(import('~/features/products/hooks/useSetProductImage'));
vi.mock(import('~/features/products/hooks/useSetProductExpiryTolerance'));
vi.mock(import('~/features/products/hooks/useSetProductParent'));
vi.mock(import('~/features/products/hooks/useSetProductParent'));
vi.mock(import('~/features/groups/hooks/useUpdateGroup'));
vi.mock(import('~/features/groups/hooks/useRenameGroup'));
vi.mock(import('~/components/common/Label'));
vi.mock(import('@mantine/dropzone'), (): any => {
    const DropzoneComponent = ({
        onDrop,
        onReject,
        children,
    }: {
        onDrop: (files: File[]) => void;
        onReject?: (fileRejections: unknown[]) => void;
        children: React.ReactNode;
    }) => {
        const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
            if (e.target.files) {
                onDrop(Array.from(e.target.files));
            }
        };
        const handleReject = () => {
            onReject?.([{ file: new File([], 'x'), errors: [{ code: 'file-invalid-type', message: 'Invalid type' }] }]);
        };
        return (
            <div>
                <input type="file" placeholder="Please choose an image" onChange={handleChange} />
                <button type="button" onClick={handleReject} aria-label="Reject image">
                    Reject
                </button>
                {children}
            </div>
        );
    };

    DropzoneComponent.Accept = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
    DropzoneComponent.Reject = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
    DropzoneComponent.Idle = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;

    return { Dropzone: DropzoneComponent };
});

let user: UserEvent;
let selectUser: UserEvent;

async function selectOption(name: string) {
    const combobox = screen.getByRole('combobox', { name: 'Category' });
    act(() => fireEvent.click(combobox));
    await selectUser.click(await screen.findByRole('option', { name }));
}

async function selectParentOption(name: string) {
    const combobox = await getParentProductCombobox();
    act(() => fireEvent.click(combobox));
    await selectUser.click(await screen.findByRole('option', { name }));
}

async function getParentProductCombobox() {
    const details = screen.getByRole('button', { name: 'Additional details' });
    if (details.getAttribute('aria-expanded') !== 'true') {
        await selectUser.click(details);
        act(() => {
            fireEvent.transitionEnd(
                document.querySelector('[data-product-advanced-fields] [role="region"]') as HTMLElement,
                { propertyName: 'height' }
            );
        });
    }
    return screen.getByRole('combobox', { name: 'Parent product' });
}

describe('<ProductBox>', () => {
    const editProduct = vi.fn<ReturnType<typeof useEditProduct>>();

    beforeEach(() => {
        editProduct.mockReset().mockResolvedValue(undefined);
        vi.mocked(useEditProduct).mockReturnValue(editProduct);
        vi.mocked(dropImageAction).mockResolvedValue(undefined);
        vi.mocked(uploadWithProgress).mockImplementation(async (_method, _url, _body, progress, response) => {
            progress?.(100);
            response?.(JSON.stringify({ token: `upload:${'a'.repeat(64)}` }));
        });
        user = userEvent.setup({ delay: null });
        selectUser = userEvent.setup();
    });

    afterEach(() => vi.clearAllMocks());

    const state = {
        groups: getGroupsFixture(),
        variants: getVariantsFixture(),
        products: getProductsFixture(),
    };

    const onClose = vi.fn();

    it('submits and closes with the parsed product name while preserving typed text until submit', async () => {
        const addProduct = vi.fn().mockResolvedValue(true);
        vi.mocked(useAddProduct).mockReturnValue(addProduct);
        render(
            <MockThemeData state={state}>
                <ProductBox opened group="Uogienės" onClose={onClose} />
            </MockThemeData>
        );
        await user.type(screen.getByRole('textbox', { name: 'Title' }), '  Nauja uogienė  ');

        expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('  Nauja uogienė  ');

        await user.click(screen.getByRole('button', { name: 'Add' }));

        expect(addProduct).toHaveBeenCalledExactlyOnceWith({
            group: 'Uogienės',
            name: 'Nauja uogienė',
            parent: undefined,
        });
        expect(onClose).toHaveBeenCalledExactlyOnceWith('Uogienės', 'Nauja uogienė');
    });

    it('does not render when opened=false', () => {
        render(
            <MockThemeData state={state}>
                <ProductBox onClose={onClose} />
            </MockThemeData>
        );

        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('renders with cancel button', () => {
        render(
            <MockThemeData state={state}>
                <ProductBox opened onClose={onClose} />
            </MockThemeData>
        );

        expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    });

    it('focuses the title when the modal focus trap activates', () => {
        vi.useFakeTimers();
        try {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            // Mantine activates its focus trap at 0 ms.
            act(() => vi.advanceTimersByTime(0));

            expect(screen.getByRole('textbox', { name: 'Title' })).toHaveFocus();
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not take focus later when its focus trap is disabled', () => {
        vi.useFakeTimers();
        try {
            render(
                <MockThemeData state={state}>
                    <button type="button">Other dialog action</button>
                    <ProductBox opened group="Uogienės" name="Avietės" trapFocus={false} onClose={onClose} />
                </MockThemeData>
            );
            const otherAction = screen.getByRole('button', { name: 'Other dialog action' });
            act(() => otherAction.focus());
            act(() => vi.advanceTimersByTime(150));

            expect(otherAction).toHaveFocus();
        } finally {
            vi.useRealTimers();
        }
    });

    it('renders without initial value', async () => {
        render(
            <MockThemeData state={state}>
                <ProductBox opened onClose={onClose} />
            </MockThemeData>
        );

        expect(screen.getByRole('heading', { name: 'Add new entry' })).toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('');
        expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
        expect(screen.queryByRole('textbox', { name: 'Expiry tolerance' })).not.toBeInTheDocument();

        const parentCombobox = await getParentProductCombobox();

        expect(parentCombobox).toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: 'Expiry tolerance' })).toHaveValue('0');

        await expectNoA11yViolations(screen.getByRole('dialog'));
    });

    it('preserves the expiry draft when advanced fields are collapsed and reopened', async () => {
        render(
            <MockThemeData state={state}>
                <ProductBox opened onClose={onClose} />
            </MockThemeData>
        );
        const details = screen.getByRole('button', { name: 'Additional details' });
        await getParentProductCombobox();
        const expiry = screen.getByRole('textbox', { name: 'Expiry tolerance' });
        await user.clear(expiry);
        await user.type(expiry, '7');

        await user.click(details);

        expect(details).toHaveAttribute('aria-expanded', 'false');

        await getParentProductCombobox();

        expect(screen.getByRole('textbox', { name: 'Expiry tolerance' })).toHaveValue('7');
    });

    it('saves a changed expiry tolerance when editing a product', async () => {
        render(
            <MockThemeData state={state}>
                <ProductBox opened group="Uogienės" name="Avietės" expiryToleranceDays={0} onClose={onClose} />
            </MockThemeData>
        );

        await getParentProductCombobox();
        await user.clear(screen.getByRole('textbox', { name: 'Expiry tolerance' }));
        await user.type(screen.getByRole('textbox', { name: 'Expiry tolerance' }), '2 sav.');
        await user.click(screen.getByRole('button', { name: 'Update' }));

        expect(editProduct).toHaveBeenCalledWith(
            expect.objectContaining({
                target: expect.objectContaining({ group: 'Uogienės', name: 'Avietės', expiryToleranceDays: 14 }),
            })
        );
    });

    it('keeps local edits when the live product changes and rebases onto the latest unedited fields', async () => {
        const { rerender } = render(
            <MockThemeData state={state}>
                <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
            </MockThemeData>
        );
        const title = screen.getByRole('textbox', { name: 'Title' });
        await user.clear(title);
        await user.type(title, 'Agrastai');

        rerender(
            <MockThemeData
                state={{
                    ...state,
                    products: state.products.map((product) =>
                        product.group === 'Uogienės' && product.name === 'Avietės'
                            ? { ...product, expiryToleranceDays: 14 }
                            : product
                    ),
                }}
            >
                <ProductBox opened group="Uogienės" name="Avietės" expiryToleranceDays={14} onClose={onClose} />
            </MockThemeData>
        );

        const keepEdits = await screen.findByRole('button', { name: 'Keep my edits' });
        const submit = screen.getByRole('button', { name: 'Update' });

        expect(title).toHaveValue('Agrastai');
        expect(submit).toBeDisabled();

        fireEvent.submit(submit.closest('form')!);

        expect(editProduct).not.toHaveBeenCalled();

        await user.click(keepEdits);
        await user.click(screen.getByRole('button', { name: 'Update' }));

        expect(editProduct).toHaveBeenCalledExactlyOnceWith({
            source: { group: 'Uogienės', name: 'Avietės' },
            expected: { parent: '', expiryToleranceDays: 14, image: '' },
            target: { group: 'Uogienės', name: 'Agrastai', parent: '', expiryToleranceDays: 14, image: undefined },
        });
    });

    it('loads server values and discards the local draft at the editor’s request', async () => {
        const { rerender } = render(
            <MockThemeData state={state}>
                <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
            </MockThemeData>
        );
        const title = screen.getByRole('textbox', { name: 'Title' });
        await user.clear(title);
        await user.type(title, 'Agrastai');

        const image = '/images/ab/cd/new.png';
        rerender(
            <MockThemeData
                state={{
                    ...state,
                    products: state.products.map((product) =>
                        product.group === 'Uogienės' && product.name === 'Avietės' ? { ...product, image } : product
                    ),
                }}
            >
                <ProductBox opened group="Uogienės" name="Avietės" image={image} onClose={onClose} />
            </MockThemeData>
        );

        await user.click(await screen.findByRole('button', { name: 'Use latest values' }));

        expect(title).toHaveValue('Avietės');
        expect(screen.getByRole('button', { name: 'Remove image' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled();

        await user.click(screen.getByRole('button', { name: 'Update' }));

        expect(editProduct).not.toHaveBeenCalled();
    });

    it('keeps the draft and prevents saving when the product disappears from the live list', async () => {
        const { rerender } = render(
            <MockThemeData state={state}>
                <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
            </MockThemeData>
        );
        const title = screen.getByRole('textbox', { name: 'Title' });
        await user.type(title, ' (draft)');

        rerender(
            <MockThemeData
                state={{
                    ...state,
                    products: state.products.filter(
                        (product) => product.group !== 'Uogienės' || product.name !== 'Avietės'
                    ),
                }}
            >
                <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
            </MockThemeData>
        );

        await expect(screen.findByRole('alert')).resolves.toHaveTextContent('This item was renamed, moved or removed.');
        expect(title).toHaveValue('Avietės (draft)');
        expect(screen.getByRole('button', { name: 'Update' })).toBeDisabled();
        expect(editProduct).not.toHaveBeenCalled();
    });

    it('keeps the draft editable after a save races with another transaction', async () => {
        editProduct.mockResolvedValueOnce({ conflict: true });
        render(
            <MockThemeData state={state}>
                <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
            </MockThemeData>
        );
        const title = screen.getByRole('textbox', { name: 'Title' });
        await user.type(title, ' (draft)');
        await user.click(screen.getByRole('button', { name: 'Update' }));

        await expect(screen.findByRole('alert')).resolves.toHaveTextContent(SchemaError.ConcurrentEdit);
        expect(title).toHaveValue('Avietės (draft)');
        expect(onClose).not.toHaveBeenCalled();
    });

    it('asks the user to choose another parent when their selection is removed remotely', async () => {
        const { rerender } = render(
            <MockThemeData state={state}>
                <ProductBox opened group="Daržovės" name="Kopūstai" onClose={onClose} />
            </MockThemeData>
        );
        await selectParentOption('Morkos');

        rerender(
            <MockThemeData
                state={{
                    ...state,
                    products: state.products.map((product) =>
                        product.group === 'Daržovės' && product.name === 'Morkos'
                            ? { ...product, name: 'Ankstyvosios morkos' }
                            : product
                    ),
                }}
            >
                <ProductBox opened group="Daržovės" name="Kopūstai" onClose={onClose} />
            </MockThemeData>
        );

        const parent = await getParentProductCombobox();
        act(() => fireEvent.click(parent));
        await screen.findByRole('option', { name: 'Ankstyvosios morkos' });
        await user.click(screen.getByRole('textbox', { name: 'Title' }));
        await user.click(screen.getByRole('button', { name: 'Update' }));

        await expect(screen.findByText(SchemaError.NotFound)).resolves.toBeInTheDocument();
        expect(editProduct).not.toHaveBeenCalled();
    });

    it('renders with initial name', () => {
        render(
            <MockThemeData state={state}>
                <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
            </MockThemeData>
        );

        expect(screen.getByRole('heading', { name: 'Edit entry' })).toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: 'Title' })).toHaveDisplayValue('Avietės');
    });

    it('shows removal only when editing and a removal handler is supplied', () => {
        const onDelete = vi.fn();

        const { rerender } = render(
            <MockThemeData state={state}>
                <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} onDelete={onDelete} />
            </MockThemeData>
        );

        expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument();

        rerender(
            <MockThemeData state={state}>
                <ProductBox opened onClose={onClose} onDelete={onDelete} />
            </MockThemeData>
        );

        expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    });

    it('renders with group name', () => {
        render(
            <MockThemeData state={state}>
                <ProductBox opened group="Uogienės" onClose={onClose} />
            </MockThemeData>
        );

        expect(screen.getByRole('combobox', { name: 'Category' })).toHaveDisplayValue('Uogienės');
    });

    it('calls onClose when close button is clicked', async () => {
        render(
            <MockThemeData state={state}>
                <ProductBox opened onClose={onClose} />
            </MockThemeData>
        );

        await user.click(screen.getByRole('button', { name: 'Close' }));

        expect(onClose).toHaveBeenCalledWith();
    });

    describe('image upload', () => {
        it('keeps the destination parent when moving a product with an expired image', async () => {
            editProduct.mockResolvedValueOnce({ imageUnavailable: true });
            const { rerender } = render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );
            await selectOption('Daržovės');
            await selectParentOption('Morkos');
            await user.upload(
                screen.getByPlaceholderText('Please choose an image'),
                new File(['image'], 'image.png', { type: 'image/png' })
            );
            await waitFor(() => expect(uploadWithProgress).toHaveBeenCalledTimes(1));
            const submit = screen.getByRole('button', { name: 'Move' });
            await waitFor(() => expect(submit).toBeEnabled());
            await user.click(submit);

            await screen.findByText(SchemaError.ImageUnavailable);
            rerender(
                <MockThemeData
                    state={{
                        ...state,
                        products: state.products.map((product) =>
                            product.group === 'Uogienės' && product.name === 'Avietės'
                                ? { ...product, group: 'Daržovės', parent: 'Morkos' }
                                : product
                        ),
                    }}
                >
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            expect(editProduct).toHaveBeenCalledExactlyOnceWith({
                source: { group: 'Uogienės', name: 'Avietės' },
                expected: { parent: '', expiryToleranceDays: 0, image: '' },
                target: {
                    group: 'Daržovės',
                    name: 'Avietės',
                    parent: 'Morkos',
                    expiryToleranceDays: 0,
                    image: `upload:${'a'.repeat(64)}`,
                },
            });

            await user.upload(
                screen.getByPlaceholderText('Please choose an image'),
                new File(['image2'], 'image.png', { type: 'image/png' })
            );
            await waitFor(() => expect(uploadWithProgress).toHaveBeenCalledTimes(2));
            await waitFor(() => expect(submit).toBeEnabled());
            await user.click(submit);

            expect(editProduct).toHaveBeenNthCalledWith(2, {
                source: { group: 'Daržovės', name: 'Avietės' },
                expected: { parent: 'Morkos', expiryToleranceDays: 0, image: '' },
                target: {
                    group: 'Daržovės',
                    name: 'Avietės',
                    parent: 'Morkos',
                    expiryToleranceDays: 0,
                    image: `upload:${'a'.repeat(64)}`,
                },
            });
            expect(onClose).toHaveBeenCalledWith('Daržovės', 'Avietės');
        });

        it('saves other fields before an expired image error and retries only the image', async () => {
            editProduct.mockResolvedValueOnce({ imageUnavailable: true });
            const { rerender } = render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" expiryToleranceDays={0} onClose={onClose} />
                </MockThemeData>
            );
            await getParentProductCombobox();
            await user.clear(screen.getByRole('textbox', { name: 'Expiry tolerance' }));
            await user.type(screen.getByRole('textbox', { name: 'Expiry tolerance' }), '2 sav.');
            await user.upload(
                screen.getByPlaceholderText('Please choose an image'),
                new File(['image'], 'image.png', { type: 'image/png' })
            );
            await waitFor(() => expect(uploadWithProgress).toHaveBeenCalledTimes(1));
            await waitFor(() => expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled());
            await user.click(screen.getByRole('button', { name: 'Update' }));

            await screen.findByText(SchemaError.ImageUnavailable);
            rerender(
                <MockThemeData
                    state={{
                        ...state,
                        products: state.products.map((product) =>
                            product.group === 'Uogienės' && product.name === 'Avietės'
                                ? { ...product, expiryToleranceDays: 14 }
                                : product
                        ),
                    }}
                >
                    <ProductBox opened group="Uogienės" name="Avietės" expiryToleranceDays={14} onClose={onClose} />
                </MockThemeData>
            );

            expect(editProduct).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ target: expect.objectContaining({ expiryToleranceDays: 14 }) })
            );

            await user.upload(
                screen.getByPlaceholderText('Please choose an image'),
                new File(['image2'], 'image.png', { type: 'image/png' })
            );
            await waitFor(() => expect(uploadWithProgress).toHaveBeenCalledTimes(2));
            await waitFor(() => expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled());
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).toHaveBeenNthCalledWith(
                2,
                expect.objectContaining({
                    expected: { parent: '', expiryToleranceDays: 14, image: '' },
                    target: expect.objectContaining({ expiryToleranceDays: 14, image: `upload:${'a'.repeat(64)}` }),
                })
            );
            expect(onClose).toHaveBeenCalledWith('Uogienės', 'Avietės');
        });

        it('does not render a remove button when no image is set', () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            expect(screen.queryByRole('button', { name: 'Remove image' })).not.toBeInTheDocument();
        });

        it('shows a preview and remove button after dropping a valid image', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            const imageInput = screen.getByPlaceholderText<HTMLInputElement>('Please choose an image');
            const file = new File(['image-data'], 'image.png', { type: 'image/png' });
            await user.upload(imageInput, file);

            await expect(screen.findByRole('button', { name: 'Remove image' })).resolves.toBeInTheDocument();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('falls back to a photo icon when the preview image fails to load', async () => {
            const { container } = render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            const imageInput = screen.getByPlaceholderText<HTMLInputElement>('Please choose an image');
            const file = new File(['image-data'], 'image.png', { type: 'image/png' });
            await user.upload(imageInput, file);
            const removeButton = await screen.findByRole('button', { name: 'Remove image' });

            // Erroring the dropzone's own preview image, not the image-backed dialog header
            // watermark - the remove button shares a positioned wrapper with the preview.
            fireEvent.error(removeButton.parentElement!.querySelector('img')!);

            expect(container.querySelector('.tabler-icon-photo')).toBeInTheDocument();
        });

        it('shows an error when the dropped file is rejected', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            await user.click(screen.getByRole('button', { name: 'Reject image' }));

            expect(screen.getByRole('alert')).toHaveTextContent('Choose a valid image file');
        });

        it('removes the image when the remove button is clicked', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            const imageInput = screen.getByPlaceholderText<HTMLInputElement>('Please choose an image');
            const file = new File(['image-data'], 'image.png', { type: 'image/png' });
            await user.upload(imageInput, file);

            await user.click(await screen.findByRole('button', { name: 'Remove image' }));

            expect(screen.queryByRole('button', { name: 'Remove image' })).not.toBeInTheDocument();
        });

        it('saves removal of an existing product image', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox
                        opened
                        group="Uogienės"
                        name="Avietės"
                        image="/images/ab/cd/current.png"
                        onClose={onClose}
                    />
                </MockThemeData>
            );

            await user.click(screen.getByRole('button', { name: 'Remove image' }));
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).toHaveBeenCalledWith(
                expect.objectContaining({
                    target: expect.objectContaining({ group: 'Uogienės', name: 'Avietės', image: '' }),
                })
            );
            expect(onClose).toHaveBeenCalledWith('Uogienės', 'Avietės');
        });

        it('sends the uploaded image via setProductImage when adding a new entry', async () => {
            const addProduct = vi.fn().mockResolvedValue(true);
            const setProductImage = vi.fn().mockResolvedValue(undefined);
            vi.mocked(useAddProduct).mockReturnValue(addProduct);
            vi.mocked(useSetProductImage).mockReturnValue(setProductImage);

            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" onClose={onClose} />
                </MockThemeData>
            );

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Agrastai');

            const imageInput = screen.getByPlaceholderText<HTMLInputElement>('Please choose an image');
            const file = new File(['image-data'], 'image.png', { type: 'image/png' });
            await user.upload(imageInput, file);
            await screen.findByRole('button', { name: 'Remove image' });

            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addProduct).toHaveBeenCalledWith({ group: 'Uogienės', name: 'Agrastai', parent: undefined });
            expect(setProductImage).toHaveBeenCalledWith({
                group: 'Uogienės',
                name: 'Agrastai',
                image: `upload:${'a'.repeat(64)}`,
            });
            expect(onClose).toHaveBeenCalledWith('Uogienės', 'Agrastai');
        });

        it('allows changing details and clearing a failed upload without creating the product a second time', async () => {
            const addProduct = vi.fn().mockResolvedValue(undefined);
            const setProductImage = vi.fn().mockRejectedValueOnce('Network Error');
            const setParent = vi.fn().mockResolvedValue(undefined);
            const setExpiry = vi.fn().mockResolvedValue(undefined);
            vi.mocked(useAddProduct).mockReturnValue(addProduct);
            vi.mocked(useSetProductImage).mockReturnValue(setProductImage);
            vi.mocked(useSetProductParent).mockReturnValue(setParent);
            vi.mocked(useSetProductExpiryTolerance).mockReturnValue(setExpiry);

            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" onClose={onClose} />
                </MockThemeData>
            );

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Agrastai');
            const imageInput = screen.getByPlaceholderText<HTMLInputElement>('Please choose an image');
            await user.upload(imageInput, new File(['image-data'], 'image.png', { type: 'image/png' }));
            await screen.findByRole('button', { name: 'Remove image' });
            await user.click(screen.getByRole('button', { name: 'Add' }));

            await expect(screen.findByRole('alert')).resolves.toHaveTextContent('Something went wrong');
            expect(screen.getByRole('textbox', { name: 'Title' })).not.toHaveAttribute('aria-invalid', 'true');
            expect(addProduct).toHaveBeenCalledTimes(1);

            await user.click(screen.getByRole('button', { name: 'Remove image' }));
            await selectParentOption('Braškės');
            const expiry = screen.getByRole('textbox', { name: 'Expiry tolerance' });
            await user.click(await getParentProductCombobox());
            await user.click(expiry);
            await user.clear(expiry);
            await user.type(expiry, '14');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addProduct).toHaveBeenCalledTimes(1);
            expect(setParent).toHaveBeenCalledExactlyOnceWith({
                group: 'Uogienės',
                name: 'Agrastai',
                parent: 'Braškės',
            });
            expect(setExpiry).toHaveBeenCalledExactlyOnceWith({ group: 'Uogienės', name: 'Agrastai', days: 14 });
            expect(onClose).toHaveBeenCalledWith('Uogienės', 'Agrastai');
        });

        it('submits the new name and staged image together', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            await user.clear(screen.getByRole('textbox', { name: 'Title' }));
            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Agrastai');

            const imageInput = screen.getByPlaceholderText<HTMLInputElement>('Please choose an image');
            const file = new File(['image-data'], 'image.png', { type: 'image/png' });
            await user.upload(imageInput, file);
            await screen.findByRole('button', { name: 'Remove image' });

            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).toHaveBeenCalledExactlyOnceWith({
                source: { group: 'Uogienės', name: 'Avietės' },
                expected: { parent: '', expiryToleranceDays: 0, image: '' },
                target: {
                    group: 'Uogienės',
                    name: 'Agrastai',
                    parent: '',
                    expiryToleranceDays: 0,
                    image: `upload:${'a'.repeat(64)}`,
                },
            });
        });

        it('does not call setProductImage when the image is unchanged', async () => {
            const addProduct = vi.fn().mockResolvedValue(true);
            const setProductImage = vi.fn();
            vi.mocked(useAddProduct).mockReturnValue(addProduct);
            vi.mocked(useSetProductImage).mockReturnValue(setProductImage);

            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" onClose={onClose} />
                </MockThemeData>
            );

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Agrastai');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addProduct).toHaveBeenCalledWith({ group: 'Uogienės', name: 'Agrastai', parent: undefined });
            expect(setProductImage).not.toHaveBeenCalled();
        });
    });

    describe('discard confirmation', () => {
        it('closes without confirmation when the form is untouched', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            await user.click(screen.getByRole('button', { name: 'Cancel' }));

            expect(onClose).toHaveBeenCalledWith();
            expect(screen.queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument();
        });

        it('asks for confirmation instead of closing when the form was changed', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'test');
            await user.click(screen.getByRole('button', { name: 'Cancel' }));

            expect(onClose).not.toHaveBeenCalled();
            await expect(screen.findByRole('button', { name: 'Discard' })).resolves.toBeInTheDocument();
        });

        it('closes after confirming discard', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'test');
            await user.click(screen.getByRole('button', { name: 'Cancel' }));
            await user.click(await screen.findByRole('button', { name: 'Discard' }));

            expect(onClose).toHaveBeenCalledWith();
        });

        it('keeps the dialog open when cancelling the discard confirmation', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'test');
            await user.click(screen.getByRole('button', { name: 'Cancel' }));
            await screen.findByRole('button', { name: 'Discard' });

            const openAlertDialog = screen.getAllByRole('alertdialog').find((el) => el.textContent)!;
            await user.click(within(openAlertDialog).getByRole('button', { name: 'Cancel' }));

            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('test');
        });
    });

    describe('calls add product handler when adding a new entry', () => {
        const addProduct = vi.fn();

        it('closes dialog without error when successfully added', async () => {
            vi.mocked(useAddProduct).mockReturnValue(addProduct.mockResolvedValue(true));
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" onClose={onClose} />
                </MockThemeData>
            );

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Agrastai');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addProduct).toHaveBeenCalledWith({ group: 'Uogienės', name: 'Agrastai', parent: undefined });
            expect(onClose).toHaveBeenCalledWith('Uogienės', 'Agrastai');
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('displays error without closing dialog when adding fails', async () => {
            vi.mocked(useAddProduct).mockReturnValue(addProduct.mockRejectedValueOnce('Failed to add'));
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" onClose={onClose} />
                </MockThemeData>
            );

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Agrastai');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addProduct).toHaveBeenCalledWith({ group: 'Uogienės', name: 'Agrastai', parent: undefined });
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
        });

        it('displays error without closing dialog when empty name field left', async () => {
            vi.mocked(useAddProduct).mockReturnValue(addProduct);
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" onClose={onClose} />
                </MockThemeData>
            );

            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addProduct).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox', { name: 'Title' })).toHaveAttribute('aria-invalid', 'true');
        });

        it('displays error without closing dialog when name already exists', async () => {
            vi.mocked(useAddProduct).mockReturnValue(addProduct);
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" onClose={onClose} />
                </MockThemeData>
            );

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Avietės');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addProduct).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox', { name: 'Title' })).toHaveFocus();
            expect(screen.getByRole('alert')).toHaveTextContent('Name already exists');
        });
    });

    describe('renaming an existing entry', () => {
        it('closes dialog without error when successfully renamed', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            await user.clear(screen.getByRole('textbox', { name: 'Title' }));
            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Agrastai');
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).toHaveBeenCalledWith(
                expect.objectContaining({
                    source: { group: 'Uogienės', name: 'Avietės' },
                    target: expect.objectContaining({ group: 'Uogienės', name: 'Agrastai' }),
                })
            );
            expect(onClose).toHaveBeenCalledWith('Uogienės', 'Agrastai');
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('displays error without closing dialog when rename fails', async () => {
            editProduct.mockRejectedValueOnce('Failed to rename');
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            await user.clear(screen.getByRole('textbox', { name: 'Title' }));
            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Agrastai');
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).toHaveBeenCalledWith(
                expect.objectContaining({
                    source: { group: 'Uogienės', name: 'Avietės' },
                    target: expect.objectContaining({ group: 'Uogienės', name: 'Agrastai' }),
                })
            );
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
        });

        it('displays error without closing dialog when empty name field left', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            await user.clear(screen.getByRole('textbox', { name: 'Title' }));
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox', { name: 'Title' })).toHaveFocus();
        });

        it('displays error without closing dialog when name already exists', async () => {
            render(
                <MockThemeData state={{ products: getProductsFixture() }}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            await user.clear(screen.getByRole('textbox', { name: 'Title' }));
            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Braškės');
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox', { name: 'Title' })).toHaveFocus();
            expect(screen.getByRole('alert')).toHaveTextContent('Name already exists');
        });

        it('closes without updating when name was not changed', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).not.toHaveBeenCalled();
            expect(onClose).toHaveBeenCalledWith('Uogienės', 'Avietės');
        });
    });

    describe('moving an existing entry', () => {
        it('closes dialog without error when successfully moved', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            await selectOption('Daržovės');
            await user.click(screen.getByRole('button', { name: 'Move' }));

            expect(editProduct).toHaveBeenCalledWith(
                expect.objectContaining({
                    source: { group: 'Uogienės', name: 'Avietės' },
                    target: expect.objectContaining({ group: 'Daržovės', name: 'Avietės' }),
                })
            );
            expect(onClose).toHaveBeenCalledWith('Daržovės', 'Avietės');
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('displays error without closing dialog when move fails', async () => {
            editProduct.mockRejectedValueOnce('Failed to move');
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            await selectOption('Daržovės');
            await user.click(screen.getByRole('button', { name: 'Move' }));

            expect(editProduct).toHaveBeenCalledWith(
                expect.objectContaining({
                    source: { group: 'Uogienės', name: 'Avietės' },
                    target: expect.objectContaining({ group: 'Daržovės', name: 'Avietės' }),
                })
            );
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
        });

        it('displays error without closing dialog when empty name field left', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            await selectOption('Daržovės');
            await user.clear(screen.getByRole('textbox', { name: 'Title' }));
            await user.click(screen.getByRole('button', { name: 'Move' }));

            expect(editProduct).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox', { name: 'Title' })).toHaveFocus();
        });

        it('displays error without closing dialog when name already exists', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            await selectOption('Daržovės');
            await user.clear(screen.getByRole('textbox', { name: 'Title' }));
            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Morkos');
            await user.click(screen.getByRole('button', { name: 'Move' }));

            expect(editProduct).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox', { name: 'Title' })).toHaveFocus();
            expect(screen.getByRole('alert')).toHaveTextContent('Name already exists');
        });

        it('closes without updating when group was not changed', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).not.toHaveBeenCalled();
            expect(onClose).toHaveBeenCalledWith('Uogienės', 'Avietės');
        });

        it('shows the Move button purely from an active category filter differing from the product, without touching the form', () => {
            render(
                <MockThemeData state={state}>
                    <GroupFilterWrapper initialState="Daržovės">
                        <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                    </GroupFilterWrapper>
                </MockThemeData>
            );

            expect(screen.getByRole('button', { name: 'Move' })).toBeInTheDocument();
        });
    });

    describe('parent product', () => {
        const stateWithChild = {
            ...state,
            products: [...getProductsFixture(), { group: 'Daržovės', name: 'Morkos (Zewa)', parent: 'Morkos' }],
        };

        it('does not show the clear button when no parent is selected', async () => {
            render(
                <MockThemeData state={stateWithChild}>
                    <ProductBox opened group="Daržovės" onClose={onClose} />
                </MockThemeData>
            );

            const combobox = await getParentProductCombobox();
            const wrapper = combobox.closest('.mantine-InputWrapper-root') as HTMLElement;

            expect(wrapper.querySelector('.mantine-InputClearButton-root')).not.toBeInTheDocument();
        });

        it('shows the product image in parent options and the selected field', async () => {
            const stateWithProductImage = {
                ...stateWithChild,
                products: stateWithChild.products.map((product) =>
                    product.name === 'Morkos' ? { ...product, image: '/images/ab/cd/morkos.png' } : product
                ),
            };
            render(
                <MockThemeData state={stateWithProductImage}>
                    <ProductBox opened group="Daržovės" onClose={onClose} />
                </MockThemeData>
            );

            const combobox = await getParentProductCombobox();
            act(() => fireEvent.click(combobox));

            expect(
                (await screen.findByRole('option', { name: 'Morkos' })).querySelector('img')?.getAttribute('src')
            ).toContain('/images/ab/cd/morkos.png?w=32');

            await selectParentOption('Morkos');

            expect(combobox.parentElement!.querySelector('img')?.getAttribute('src')).toContain(
                '/images/ab/cd/morkos.png?w=32'
            );
        });

        it('offers products from the currently selected category as parent options', async () => {
            render(
                <MockThemeData state={stateWithChild}>
                    <ProductBox opened group="Daržovės" onClose={onClose} />
                </MockThemeData>
            );

            const combobox = await getParentProductCombobox();
            act(() => fireEvent.click(combobox));

            await expect(screen.findByRole('option', { name: 'Morkos' })).resolves.toBeInTheDocument();
            expect(screen.getByRole('option', { name: 'Kopūstai' })).toBeInTheDocument();
            expect(screen.getByRole('option', { name: 'Morkos (Zewa)' })).toBeInTheDocument();
        });

        it('orders parent options by tree structure (children directly under their parent), not alphabetically', async () => {
            const treeState = {
                ...state,
                products: [
                    { group: 'Daržovės', name: 'Morkos' },
                    { group: 'Daržovės', name: 'Beta' },
                    { group: 'Daržovės', name: 'Zewa', parent: 'Morkos' },
                    { group: 'Daržovės', name: 'Kopūstai' },
                ],
            };

            render(
                <MockThemeData state={treeState}>
                    <ProductBox opened group="Daržovės" onClose={onClose} />
                </MockThemeData>
            );

            const combobox = await getParentProductCombobox();
            act(() => fireEvent.click(combobox));

            const options = (await screen.findAllByRole('option')).map(
                (o) => o.querySelector('[data-product-label]')?.textContent
            );

            expect(options).toStrictEqual(['Morkos', 'Zewa', 'Beta', 'Kopūstai']);
        });

        it('indents child options to reflect their depth in the tree', async () => {
            const treeState = {
                ...state,
                products: [
                    { group: 'Daržovės', name: 'Morkos' },
                    { group: 'Daržovės', name: 'Zewa', parent: 'Morkos' },
                ],
            };

            render(
                <MockThemeData state={treeState}>
                    <ProductBox opened group="Daržovės" onClose={onClose} />
                </MockThemeData>
            );

            const combobox = await getParentProductCombobox();
            act(() => fireEvent.click(combobox));

            expect((await screen.findByRole('option', { name: 'Morkos' })).querySelector('div')).toHaveStyle({
                paddingInlineStart: '0px',
            });
            expect(screen.getByRole('option', { name: 'Zewa' }).querySelector('div')).toHaveStyle({
                paddingInlineStart: '16px',
            });
        });

        it('does not offer products from a different category', async () => {
            render(
                <MockThemeData state={stateWithChild}>
                    <ProductBox opened group="Daržovės" onClose={onClose} />
                </MockThemeData>
            );

            const combobox = await getParentProductCombobox();
            act(() => fireEvent.click(combobox));

            expect(screen.queryByRole('option', { name: 'Avietės' })).not.toBeInTheDocument();
        });

        it('excludes the product itself and its descendants (would create a cycle)', async () => {
            render(
                <MockThemeData state={stateWithChild}>
                    <ProductBox opened group="Daržovės" name="Morkos" onClose={onClose} />
                </MockThemeData>
            );

            const combobox = await getParentProductCombobox();
            act(() => fireEvent.click(combobox));
            const remainingOption = await screen.findByRole('option', { name: 'Kopūstai' });

            expect(screen.queryByRole('option', { name: 'Morkos' })).not.toBeInTheDocument();
            expect(screen.queryByRole('option', { name: 'Morkos (Zewa)' })).not.toBeInTheDocument();
            expect(remainingOption).toBeInTheDocument();
        });

        it('does not hang when walking a pre-existing cyclic parent chain in the data', async () => {
            const cyclicState = {
                ...state,
                products: [
                    ...getProductsFixture(),
                    { group: 'Daržovės', name: 'CiklinisA', parent: 'CiklinisB' },
                    { group: 'Daržovės', name: 'CiklinisB', parent: 'CiklinisA' },
                ],
            };

            render(
                <MockThemeData state={cyclicState}>
                    <ProductBox opened group="Daržovės" name="CiklinisA" onClose={onClose} />
                </MockThemeData>
            );

            const combobox = await getParentProductCombobox();
            act(() => fireEvent.click(combobox));
            const remainingOption = await screen.findByRole('option', { name: 'Kopūstai' });

            // CiklinisA is excluded as its own parent option; CiklinisB (its cyclic "descendant"
            // per the corrupted data) is also excluded, but unrelated products remain offered.
            expect(screen.queryByRole('option', { name: 'CiklinisA' })).not.toBeInTheDocument();
            expect(screen.queryByRole('option', { name: 'CiklinisB' })).not.toBeInTheDocument();
            expect(remainingOption).toBeInTheDocument();
        });

        it('passes the selected parent when adding a new product', async () => {
            const addProduct = vi.fn().mockResolvedValueOnce(true);
            vi.mocked(useAddProduct).mockReturnValue(addProduct);
            render(
                <MockThemeData state={stateWithChild}>
                    <ProductBox opened group="Daržovės" onClose={onClose} />
                </MockThemeData>
            );

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Morkos (Perlan)');
            await selectParentOption('Morkos');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addProduct).toHaveBeenCalledWith({ group: 'Daržovės', name: 'Morkos (Perlan)', parent: 'Morkos' });
        });

        it('saves a new parent on an existing product', async () => {
            render(
                <MockThemeData state={stateWithChild}>
                    <ProductBox opened group="Daržovės" name="Kopūstai" onClose={onClose} />
                </MockThemeData>
            );

            await selectParentOption('Morkos');
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).toHaveBeenCalledWith(
                expect.objectContaining({
                    target: expect.objectContaining({ group: 'Daržovės', name: 'Kopūstai', parent: 'Morkos' }),
                })
            );
        });

        it('skips the save when the parent is unchanged', async () => {
            render(
                <MockThemeData state={stateWithChild}>
                    <ProductBox opened group="Daržovės" name="Kopūstai" onClose={onClose} />
                </MockThemeData>
            );

            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).not.toHaveBeenCalled();
        });

        it('clears the selected parent when it is no longer valid for the newly selected category', async () => {
            render(
                <MockThemeData state={stateWithChild}>
                    <ProductBox opened group="Daržovės" name="Kopūstai" parent="Morkos" onClose={onClose} />
                </MockThemeData>
            );

            const parentCombobox = await getParentProductCombobox();

            expect(parentCombobox).toHaveValue('Morkos');

            // Switching away then back to the original category: parentOptions no longer contains
            // 'Morkos' at the intermediate step, so the field is cleared - and it stays cleared
            // (not restored) once we're back, since the clearing effect only ever moves value -> ''.
            await selectOption('Uogienės');
            await selectOption('Daržovės');

            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).toHaveBeenCalledWith(
                expect.objectContaining({
                    target: expect.objectContaining({ group: 'Daržovės', name: 'Kopūstai', parent: '' }),
                })
            );
        });

        it('clears the parent when the selection is removed and Update is clicked', async () => {
            render(
                <MockThemeData state={stateWithChild}>
                    <ProductBox opened group="Daržovės" name="Kopūstai" parent="Morkos" onClose={onClose} />
                </MockThemeData>
            );

            const combobox = await getParentProductCombobox();
            const wrapper = combobox.closest('.mantine-InputWrapper-root') as HTMLElement;
            const clearButton = wrapper.querySelector('.mantine-InputClearButton-root') as HTMLElement;

            await user.click(clearButton);

            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).toHaveBeenCalledWith(
                expect.objectContaining({
                    target: expect.objectContaining({ group: 'Daržovės', name: 'Kopūstai', parent: '' }),
                })
            );
        });

        it('blocks a category change for a product that has children', async () => {
            render(
                <MockThemeData state={stateWithChild}>
                    <ProductBox opened group="Daržovės" name="Morkos" onClose={onClose} />
                </MockThemeData>
            );

            await selectOption('Uogienės');
            await user.click(screen.getByRole('button', { name: 'Move' }));

            expect(editProduct).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('combobox', { name: 'Category' })).toHaveAttribute('aria-invalid', 'true');
        });
    });

    describe('schema errors', () => {
        it('rejects an invalid expiry tolerance before saving', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" name="Avietės" onClose={onClose} />
                </MockThemeData>
            );

            await getParentProductCombobox();
            await user.clear(screen.getByRole('textbox', { name: 'Expiry tolerance' }));
            await user.type(screen.getByRole('textbox', { name: 'Expiry tolerance' }), 'tomorrow');
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(editProduct).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox', { name: 'Expiry tolerance' })).toHaveAttribute('aria-invalid', 'true');
            expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid expiry tolerance');
        });

        it('displays error when group is empty', async () => {
            const addProduct = vi.fn();
            vi.mocked(useAddProduct).mockReturnValue(addProduct);

            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Test');
            await user.clear(screen.getByRole('combobox', { name: 'Category' }));
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addProduct).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('combobox', { name: 'Category' })).toHaveAttribute('aria-invalid', 'true');
        });

        it('displays error when name contains colon', async () => {
            const addProduct = vi.fn();
            vi.mocked(useAddProduct).mockReturnValue(addProduct);

            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" onClose={onClose} />
                </MockThemeData>
            );

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Test:Name');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addProduct).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('alert')).toHaveTextContent('Cannot contain ":" character');
        });
    });

    describe('loading state with fake timers', () => {
        let resolveAdd: () => void;

        afterEach(() => vi.useRealTimers());

        it('shows loading state after 300ms delay when submitting form', async () => {
            const addProduct = vi.fn().mockImplementation(
                () =>
                    new Promise<void>((resolve) => {
                        resolveAdd = resolve;
                    })
            );
            vi.mocked(useAddProduct).mockReturnValue(addProduct);

            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            await selectOption('Daržovės');
            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'New Entry');

            const addButton = screen.getByRole('button', { name: 'Add' });
            vi.useFakeTimers();
            act(() => fireEvent.click(addButton));

            expect(addButton).toBeDisabled();
            expect(within(addButton).queryByRole('progressbar', { hidden: true })).not.toBeInTheDocument();

            // Advance timers by 300ms to trigger loading state
            await act(() => vi.advanceTimersByTimeAsync(300));

            expect(within(addButton).getByRole('progressbar', { hidden: true })).toBeInTheDocument();

            // Complete the async operation and flush microtasks
            await act(async () => {
                resolveAdd();
                await vi.runAllTimersAsync();
            });

            // Button should be enabled again after operation completes
            expect(addButton).not.toBeDisabled();
        });

        it('clears timeout when operation completes before 300ms', async () => {
            const addProduct = vi.fn().mockImplementation(
                () =>
                    new Promise<void>((resolve) => {
                        resolveAdd = resolve;
                    })
            );
            vi.mocked(useAddProduct).mockReturnValue(addProduct);

            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            await selectOption('Daržovės');
            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Fast Entry');

            const addButton = screen.getByRole('button', { name: 'Add' });
            vi.useFakeTimers();
            act(() => fireEvent.click(addButton));

            // Complete the async operation immediately (before 300ms) — clears the timeout
            await act(() => {
                resolveAdd();
            });

            // Advance timers by less than 300ms — timeout already cleared, no loading state
            await act(() => vi.advanceTimersByTimeAsync(200));

            expect(addButton).not.toBeDisabled();
            expect(onClose).toHaveBeenCalledWith('Daržovės', 'Fast Entry');
        });
    });

    describe('inline category creation', () => {
        it('"New category" option is present in the dropdown', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            act(() => fireEvent.click(screen.getByRole('combobox', { name: 'Category' })));

            expect(screen.getByRole('option', { name: 'New category' })).toContainElement(
                screen.getByText('New category').closest('[data-separator="true"]')
            );
        });

        it('selecting "New category" opens GroupBox instead of setting the field', async () => {
            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            await selectOption('New category');

            expect(screen.getByRole('heading', { name: 'Add new category' })).toBeInTheDocument();
        });

        // Mantine's Select keeps showing the clicked sentinel option's own label as its search
        // text regardless of what `value` does afterwards (a known Select limitation, not
        // specific to this flow) - these check the functional outcome (the group a submission
        // actually uses) rather than the field's transient displayed text.
        it('uses the newly created category on submit', async () => {
            const updateGroup = vi.fn().mockResolvedValue(true);
            vi.mocked(useUpdateGroup).mockReturnValue(updateGroup);
            const addProduct = vi.fn().mockResolvedValue(true);
            vi.mocked(useAddProduct).mockReturnValue(addProduct);

            render(
                <MockThemeData state={state}>
                    <ProductBox opened onClose={onClose} />
                </MockThemeData>
            );

            await selectOption('New category');
            const groupDialog = screen.getByRole('dialog', { name: 'Add new category' });
            await user.type(within(groupDialog).getByRole('textbox', { name: 'Category name' }), 'Konservai');
            await user.click(within(groupDialog).getByRole('button', { name: 'Add' }));

            expect(updateGroup).toHaveBeenCalledWith(
                { group: 'Konservai', annual: true, review: false, image: '' },
                undefined,
                null
            );

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Uogienė');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addProduct).toHaveBeenCalledWith({ group: 'Konservai', name: 'Uogienė', parent: undefined });
        });

        it('does not change the category used on submit when GroupBox is cancelled', async () => {
            const addProduct = vi.fn().mockResolvedValue(true);
            vi.mocked(useAddProduct).mockReturnValue(addProduct);

            render(
                <MockThemeData state={state}>
                    <ProductBox opened group="Uogienės" onClose={onClose} />
                </MockThemeData>
            );

            await selectOption('New category');
            const groupDialog = screen.getByRole('dialog', { name: 'Add new category' });
            await user.click(within(groupDialog).getByRole('button', { name: 'Cancel' }));

            await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Serbentai');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addProduct).toHaveBeenCalledWith({ group: 'Uogienės', name: 'Serbentai', parent: undefined });
        });
    });
});
