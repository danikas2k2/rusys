import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import user from '@testing-library/user-event';
import { getGroupsFixture } from '@tests/fixtures';
import { MockApp } from '@tests/MockApp';

import type React from 'react';

import { GroupBox } from '~/features/groups/GroupBox';
import { useRenameGroup } from '~/features/groups/hooks/useRenameGroup';
import { useUpdateGroup } from '~/features/groups/hooks/useUpdateGroup';
import { trackFaroEvent } from '~/lib/observability/faro';
import { uploadWithProgress } from '~/lib/utils/uploadWithProgress';
import { SchemaError } from '~/schema';
import { dropImageAction } from '~/server/actions/images';

vi.mock(import('~/server/actions/images'));
vi.mock(import('~/lib/utils/uploadWithProgress'));

vi.mock(import('~/lib/observability/faro'), () => ({ trackFaroEvent: vi.fn() }));
vi.mock(import('~/components/common/Label'));
vi.mock(import('~/features/groups/hooks/useRenameGroup'));
vi.mock(import('~/features/groups/hooks/useUpdateGroup'));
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

describe('<GroupBox>', () => {
    beforeEach(() => {
        vi.mocked(dropImageAction).mockResolvedValue(undefined);
        vi.mocked(uploadWithProgress).mockImplementation(async (_method, _url, _body, progress, response) => {
            progress?.(100);
            response?.(JSON.stringify({ token: `upload:${'a'.repeat(64)}` }));
        });
    });

    afterEach(() => vi.clearAllMocks());

    const state = {
        groups: getGroupsFixture(),
    };

    const onClose = vi.fn();

    it('keeps the local name and takes remote settings after a live conflict', async () => {
        const group = { group: 'Trilitrai', order: 0, annual: true, review: false };
        const rename = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useRenameGroup).mockReturnValue(rename);
        const dialog = (review: boolean) => (
            <MockApp state={{ groups: [{ ...group, review }] }}>
                <GroupBox opened {...group} onClose={onClose} />
            </MockApp>
        );
        const { rerender } = render(dialog(false));
        const name = screen.getByRole('textbox', { name: 'Category name' });
        await user.clear(name);
        await user.type(name, 'Kompotai');

        rerender(dialog(true));
        const save = screen.getByRole('button', { name: 'Update' });
        await waitFor(() => expect(save).toBeDisabled());

        expect(name).toHaveValue('Kompotai');

        await user.click(screen.getByRole('button', { name: 'Keep my edits' }));

        expect(name).toHaveFocus();
        expect(screen.getByRole('checkbox', { name: 'Review' })).toBeChecked();

        await user.click(save);

        expect(rename).toHaveBeenCalledWith(
            { group: 'Trilitrai', targetGroup: 'Kompotai', annual: true, review: true, image: '' },
            undefined,
            { annual: true, review: true, image: '' }
        );
    });

    it('tracks completed field edits and invalid input without sending values', async () => {
        render(
            <MockApp state={state}>
                <GroupBox opened onClose={onClose} />
            </MockApp>
        );
        const input = screen.getByRole('textbox', { name: 'Category name' });
        await user.type(input, 'Private category name');

        expect(trackFaroEvent).not.toHaveBeenCalledWith('form_field_changed', expect.anything());

        await user.tab();

        expect(trackFaroEvent).toHaveBeenCalledWith('form_field_changed', { form: 'group', field: 'group' });

        await user.clear(input);
        await user.click(screen.getByRole('button', { name: 'Add' }));

        expect(trackFaroEvent).toHaveBeenCalledWith('form_submitted', { form: 'group' });
        expect(trackFaroEvent).toHaveBeenCalledWith('form_validation_failed', { form: 'group', field: 'group' });
        expect(JSON.stringify(vi.mocked(trackFaroEvent).mock.calls)).not.toContain('Private category name');
    });

    it('does not render when opened=false', () => {
        render(
            <MockApp state={state}>
                <GroupBox onClose={onClose} />
            </MockApp>
        );

        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('renders with cancel button', () => {
        render(
            <MockApp state={state}>
                <GroupBox opened onClose={onClose} />
            </MockApp>
        );

        expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    });

    it('focuses the category name when the modal focus trap activates', () => {
        vi.useFakeTimers();
        try {
            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            act(() => vi.advanceTimersByTime(0));

            expect(screen.getByRole('textbox', { name: 'Category name' })).toHaveFocus();
        } finally {
            vi.useRealTimers();
        }
    });

    it('renders without initial value', () => {
        render(
            <MockApp state={state}>
                <GroupBox opened onClose={onClose} />
            </MockApp>
        );

        expect(screen.getByRole('heading', { name: 'Add new category' })).toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: 'Category name' })).toHaveValue('');
        expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
    });

    it('renders with initial name', () => {
        render(
            <MockApp state={state}>
                <GroupBox opened group="Initial Group" onClose={onClose} />
            </MockApp>
        );

        expect(screen.getByRole('heading', { name: 'Edit category' })).toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: 'Category name' })).toHaveValue('Initial Group');
        expect(screen.getByRole('button', { name: 'Update' })).toBeInTheDocument();
    });

    it('shows icon-only removal only while editing and calls its handler', async () => {
        const onDelete = vi.fn();
        const { rerender } = render(
            <MockApp state={state}>
                <GroupBox opened onClose={onClose} onDelete={onDelete} />
            </MockApp>
        );

        expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();

        rerender(
            <MockApp state={state}>
                <GroupBox opened group="Daržovės" onClose={onClose} onDelete={onDelete} />
            </MockApp>
        );
        const remove = screen.getByRole('button', { name: 'Remove' });

        expect(remove).not.toHaveTextContent('Remove');

        await user.click(remove);

        expect(onDelete).toHaveBeenCalledTimes(1);
    });

    it('renders with the review checkbox checked when initially true', () => {
        render(
            <MockApp state={state}>
                <GroupBox opened group="Initial Group" review onClose={onClose} />
            </MockApp>
        );

        expect(screen.getByRole('checkbox', { name: /Review/ })).toBeChecked();
    });

    describe('image upload', () => {
        it('retries a renamed category after an expired image without renaming it twice', async () => {
            const rename = vi.fn().mockRejectedValueOnce(new Error(SchemaError.ImageUnavailable));
            const update = vi.fn().mockResolvedValue(undefined);
            vi.mocked(useRenameGroup).mockReturnValue(rename);
            vi.mocked(useUpdateGroup).mockReturnValue(update);
            render(
                <MockApp state={state}>
                    <GroupBox opened group="Uogienės" onClose={onClose} />
                </MockApp>
            );
            await user.clear(screen.getByRole('textbox', { name: 'Category name' }));
            await user.type(screen.getByRole('textbox', { name: 'Category name' }), 'Nauja');
            await user.upload(
                screen.getByPlaceholderText('Please choose an image'),
                new File(['image'], 'image.png', { type: 'image/png' })
            );
            await user.click(screen.getByRole('button', { name: 'Update' }));

            await expect(screen.findByRole('alert')).resolves.toHaveTextContent(SchemaError.ImageUnavailable);

            await user.upload(
                screen.getByPlaceholderText('Please choose an image'),
                new File(['image2'], 'image.png', { type: 'image/png' })
            );
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(rename).toHaveBeenCalledTimes(1);
            expect(update).toHaveBeenCalledWith(
                expect.objectContaining({ group: 'Nauja', image: `upload:${'a'.repeat(64)}` }),
                undefined,
                { annual: true, review: false, image: '' }
            );
            expect(onClose).toHaveBeenCalledWith('Nauja');
        });

        it('does not render a remove button when no image is set', () => {
            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            expect(screen.queryByRole('button', { name: 'Remove image' })).not.toBeInTheDocument();
        });

        it('shows a preview and remove button after dropping a valid image', async () => {
            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            const imageInput = screen.getByPlaceholderText<HTMLInputElement>('Please choose an image');
            const file = new File(['image-data'], 'image.png', { type: 'image/png' });
            await user.upload(imageInput, file);

            await expect(screen.findByRole('button', { name: 'Remove image' })).resolves.toBeInTheDocument();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('falls back to a photo icon when the preview image fails to load', async () => {
            const { container } = render(
                <MockApp state={state}>
                    <GroupBox opened group="Daržovės" onClose={onClose} />
                </MockApp>
            );

            const imageInput = screen.getByPlaceholderText<HTMLInputElement>('Please choose an image');
            const file = new File(['image-data'], 'image.png', { type: 'image/png' });
            await user.upload(imageInput, file);
            await screen.findByRole('button', { name: 'Remove image' });

            fireEvent.error(container.querySelector('img')!);

            expect(container.querySelector('.tabler-icon-photo')).toBeInTheDocument();
        });

        it('shows an error when the dropped file is rejected', async () => {
            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.click(screen.getByRole('button', { name: 'Reject image' }));

            expect(screen.getByRole('alert')).toHaveTextContent('Choose a valid image file');
        });

        it('removes the image when the remove button is clicked', async () => {
            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            const imageInput = screen.getByPlaceholderText<HTMLInputElement>('Please choose an image');
            const file = new File(['image-data'], 'image.png', { type: 'image/png' });
            await user.upload(imageInput, file);

            await user.click(await screen.findByRole('button', { name: 'Remove image' }));

            expect(screen.queryByRole('button', { name: 'Remove image' })).not.toBeInTheDocument();
        });

        it('sends the uploaded image when adding a new category', async () => {
            const addGroup = vi.fn().mockResolvedValue(true);
            vi.mocked(useUpdateGroup).mockReturnValue(addGroup);

            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.type(screen.getByRole('textbox', { name: 'Category name' }), 'Buitinė chemija');

            const imageInput = screen.getByPlaceholderText<HTMLInputElement>('Please choose an image');
            const file = new File(['image-data'], 'image.png', { type: 'image/png' });
            await user.upload(imageInput, file);
            await screen.findByRole('button', { name: 'Remove image' });

            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addGroup).toHaveBeenCalledWith(
                {
                    group: 'Buitinė chemija',
                    annual: true,
                    review: false,
                    image: `upload:${'a'.repeat(64)}`,
                },
                undefined,
                null
            );
        });
    });

    it('calls onClose when close button is clicked', async () => {
        render(
            <MockApp state={state}>
                <GroupBox opened onClose={onClose} />
            </MockApp>
        );

        await user.click(screen.getByRole('button', { name: 'Close' }));

        expect(onClose).toHaveBeenCalledWith();
    });

    describe('discard confirmation', () => {
        it('closes without confirmation when the form is untouched', async () => {
            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.click(screen.getByRole('button', { name: 'Cancel' }));

            expect(onClose).toHaveBeenCalledWith();
            expect(screen.queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument();
        });

        it('asks for confirmation instead of closing when the form was changed', async () => {
            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.type(screen.getByRole('textbox', { name: 'Category name' }), 'test');
            await user.click(screen.getByRole('button', { name: 'Cancel' }));

            expect(onClose).not.toHaveBeenCalled();
            await expect(screen.findByRole('button', { name: 'Discard' })).resolves.toBeInTheDocument();
        });

        it('closes after confirming discard', async () => {
            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.type(screen.getByRole('textbox', { name: 'Category name' }), 'test');
            await user.click(screen.getByRole('button', { name: 'Cancel' }));
            await user.click(await screen.findByRole('button', { name: 'Discard' }));

            expect(onClose).toHaveBeenCalledWith();
        });

        it('keeps the dialog open when cancelling the discard confirmation', async () => {
            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.type(screen.getByRole('textbox', { name: 'Category name' }), 'test');
            await user.click(screen.getByRole('button', { name: 'Cancel' }));
            await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));

            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox', { name: 'Category name' })).toHaveValue('test');
        });
    });

    describe('calls update group handler when adding a new entry', () => {
        const addGroup = vi.fn();

        it('closes dialog without error when successfully added', async () => {
            vi.mocked(useUpdateGroup).mockReturnValue(addGroup.mockResolvedValue(true));

            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.type(screen.getByRole('textbox'), 'Buitinė chemija');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addGroup).toHaveBeenCalledWith(
                { group: 'Buitinė chemija', annual: true, review: false, image: '' },
                undefined,
                null
            );
            expect(onClose).toHaveBeenCalledWith('Buitinė chemija');
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('renders with the review checkbox unchecked by default', async () => {
            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            expect(screen.getByRole('checkbox', { name: /Review/ })).not.toBeChecked();
        });

        it('sends review = true when the checkbox is checked', async () => {
            vi.mocked(useUpdateGroup).mockReturnValue(addGroup.mockResolvedValue(true));

            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.type(screen.getByRole('textbox'), 'Buitinė chemija');
            await user.click(screen.getByRole('checkbox', { name: /Review/ }));
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addGroup).toHaveBeenCalledWith(
                { group: 'Buitinė chemija', annual: true, review: true, image: '' },
                undefined,
                null
            );
            expect(onClose).toHaveBeenCalledWith('Buitinė chemija');
        });

        it('displays error without closing dialog when adding fails', async () => {
            vi.mocked(useUpdateGroup).mockReturnValue(addGroup.mockRejectedValueOnce('Failed to add'));
            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );
            await user.type(screen.getByRole('textbox', { name: 'Category name' }), 'Buitinė chemija');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addGroup).toHaveBeenCalledWith(
                { group: 'Buitinė chemija', annual: true, review: false, image: '' },
                undefined,
                null
            );
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
        });

        it('displays error without closing dialog when empty name field left', async () => {
            vi.mocked(useUpdateGroup).mockReturnValue(addGroup);

            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addGroup).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox')).toHaveFocus();
        });

        it('rejects a whitespace-only category name', async () => {
            vi.mocked(useUpdateGroup).mockReturnValue(addGroup);

            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.type(screen.getByRole('textbox'), '   ');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addGroup).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('alert')).toHaveTextContent('Category is required');
        });

        it('displays error without closing dialog when name already exists', async () => {
            vi.mocked(useUpdateGroup).mockReturnValue(addGroup);

            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.type(screen.getByRole('textbox'), 'Uogienės');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addGroup).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox')).toHaveFocus();
            expect(screen.getByRole('alert')).toHaveTextContent('Category already exists');
        });

        it('displays error without closing dialog when name contains colon', async () => {
            vi.mocked(useUpdateGroup).mockReturnValue(addGroup);

            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.type(screen.getByRole('textbox'), 'Group:Name');
            await user.click(screen.getByRole('button', { name: 'Add' }));

            expect(addGroup).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox')).toHaveFocus();
            expect(screen.getByRole('alert')).toHaveTextContent('Cannot contain ":" character');
        });
    });

    it('uses a trimmed group name in the request and close callback', async () => {
        const update = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useUpdateGroup).mockReturnValue(update);
        render(
            <MockApp state={state}>
                <GroupBox opened onClose={onClose} />
            </MockApp>
        );
        await user.type(screen.getByRole('textbox'), '  New group  ');
        await user.click(screen.getByRole('button', { name: 'Add' }));

        expect(update).toHaveBeenCalledWith(
            { group: 'New group', annual: true, review: false, image: '' },
            undefined,
            null
        );
        expect(onClose).toHaveBeenCalledWith('New group');
    });

    describe('calls rename group handler when updating an existing entry', () => {
        const renameGroup = vi.fn();

        it('closes dialog without error when successfully renamed', async () => {
            vi.mocked(useRenameGroup).mockReturnValue(renameGroup.mockResolvedValueOnce(true));

            render(
                <MockApp state={state}>
                    <GroupBox opened group="Daržovės" onClose={onClose} />
                </MockApp>
            );

            await user.clear(screen.getByRole('textbox'));
            await user.type(screen.getByRole('textbox'), 'Konservai');
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(renameGroup).toHaveBeenCalledWith(
                {
                    group: 'Daržovės',
                    targetGroup: 'Konservai',
                    annual: true,
                    review: false,
                    image: '',
                },
                undefined,
                { annual: true, review: false, image: '' }
            );
            expect(onClose).toHaveBeenCalledWith('Konservai');
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('displays error without closing dialog when rename fails', async () => {
            vi.mocked(useRenameGroup).mockReturnValue(renameGroup.mockRejectedValueOnce('Failed to rename'));

            render(
                <MockApp state={state}>
                    <GroupBox opened group="Daržovės" onClose={onClose} />
                </MockApp>
            );

            await user.clear(screen.getByRole('textbox'));
            await user.type(screen.getByRole('textbox'), 'Konservai');
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(renameGroup).toHaveBeenCalledWith(
                {
                    group: 'Daržovės',
                    targetGroup: 'Konservai',
                    annual: true,
                    review: false,
                    image: '',
                },
                undefined,
                { annual: true, review: false, image: '' }
            );
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
        });

        it('displays error without closing dialog when empty name field left', async () => {
            vi.mocked(useRenameGroup).mockReturnValue(renameGroup);

            render(
                <MockApp state={state}>
                    <GroupBox opened group="Daržovės" onClose={onClose} />
                </MockApp>
            );

            await user.clear(screen.getByRole('textbox'));
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(renameGroup).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox')).toHaveFocus();
        });

        it('displays error without closing dialog when name already exists', async () => {
            vi.mocked(useRenameGroup).mockReturnValue(renameGroup);

            render(
                <MockApp state={state}>
                    <GroupBox opened group="Daržovės" onClose={onClose} />
                </MockApp>
            );

            await user.clear(screen.getByRole('textbox'));
            await user.type(screen.getByRole('textbox'), 'Uogienės');
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(renameGroup).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox')).toHaveFocus();
            expect(screen.getByRole('alert')).toHaveTextContent('Category already exists');
        });

        it('displays error without closing dialog when name contains colon', async () => {
            vi.mocked(useRenameGroup).mockReturnValue(renameGroup);

            render(
                <MockApp state={state}>
                    <GroupBox opened group="Daržovės" onClose={onClose} />
                </MockApp>
            );

            await user.clear(screen.getByRole('textbox'));
            await user.type(screen.getByRole('textbox'), 'Group:Name');
            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(renameGroup).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
            expect(screen.getByRole('textbox')).toHaveFocus();
            expect(screen.getByRole('alert')).toHaveTextContent('Cannot contain ":" character');
        });

        it('closes without updating when name was not changed', async () => {
            vi.mocked(useRenameGroup).mockReturnValue(renameGroup);

            render(
                <MockApp state={state}>
                    <GroupBox opened group="Daržovės" onClose={onClose} />
                </MockApp>
            );

            await user.click(screen.getByRole('button', { name: 'Update' }));

            expect(renameGroup).not.toHaveBeenCalled();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
            expect(onClose).toHaveBeenCalledWith('Daržovės');
        });
    });

    describe('loading state with fake timers', () => {
        let resolveUpdate: () => void;

        afterEach(() => vi.useRealTimers());

        it('shows loading state after 300ms delay when submitting form', async () => {
            const updateGroup = vi.fn().mockImplementation(
                () =>
                    new Promise<void>((resolve) => {
                        resolveUpdate = resolve;
                    })
            );
            vi.mocked(useUpdateGroup).mockReturnValue(updateGroup);

            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.type(screen.getByRole('textbox', { name: 'Category name' }), 'New Group');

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
                resolveUpdate();
                await vi.runAllTimersAsync();
            });

            expect(addButton).not.toBeDisabled();
        });

        it('clears timeout when operation completes before 300ms', async () => {
            const updateGroup = vi.fn().mockImplementation(
                () =>
                    new Promise<void>((resolve) => {
                        resolveUpdate = resolve;
                    })
            );
            vi.mocked(useUpdateGroup).mockReturnValue(updateGroup);

            render(
                <MockApp state={state}>
                    <GroupBox opened onClose={onClose} />
                </MockApp>
            );

            await user.type(screen.getByRole('textbox', { name: 'Category name' }), 'Fast Group');

            const addButton = screen.getByRole('button', { name: 'Add' });
            vi.useFakeTimers();
            act(() => fireEvent.click(addButton));

            // Complete the async operation immediately (before 300ms)
            await act(() => {
                resolveUpdate();
            });

            // Advance timers by less than 300ms — timeout already cleared
            await act(() => vi.advanceTimersByTimeAsync(200));

            expect(addButton).not.toBeDisabled();
            expect(onClose).toHaveBeenCalledWith('Fast Group');
        });
    });
});
