import { render, screen } from '@testing-library/react';
import { MockThemeActive } from '@tests/MockThemeActive';

import type React from 'react';

import { ActiveImportBox } from '~/features/dialogs/ActiveImportBox';
import { ImportBox } from '~/features/dialogs/ImportBox';

vi.mock(import('~/features/dialogs/ImportBox'), () => ({
    ImportBox: vi.fn(() => <div>ImportBox</div>),
}));

describe('<ActiveImportBox>', () => {
    afterEach(() => vi.clearAllMocks());

    it('renders ImportBox when action is import', () => {
        render(
            <MockThemeActive active={{ action: 'import' }}>
                <ActiveImportBox />
            </MockThemeActive>
        );

        expect(screen.getByText('ImportBox')).toBeInTheDocument();
        expect(ImportBox).toHaveBeenCalledWith(
            expect.objectContaining({
                opened: true,
                onClose: expect.any(Function),
            }),
            undefined
        );
    });

    it('does not render ImportBox when action is not import', () => {
        render(
            <MockThemeActive active={{ action: 'update' }}>
                <ActiveImportBox />
            </MockThemeActive>
        );

        expect(screen.getByText('ImportBox')).toBeInTheDocument();
        expect(ImportBox).toHaveBeenCalledWith(
            expect.objectContaining({
                opened: false,
                onClose: expect.any(Function),
            }),
            undefined
        );
    });

    it('does not render ImportBox when active is undefined', () => {
        render(
            <MockThemeActive>
                <ActiveImportBox />
            </MockThemeActive>
        );

        expect(screen.getByText('ImportBox')).toBeInTheDocument();
        expect(ImportBox).toHaveBeenCalledWith(
            expect.objectContaining({
                opened: false,
                onClose: expect.any(Function),
            }),
            undefined
        );
    });

    it('calls setActive when onClose is called', () => {
        let mockClose: (() => void) | null = null;
        vi.mocked(ImportBox).mockImplementation(({ onClose }: React.ComponentProps<typeof ImportBox>) => {
            mockClose = onClose;
            return <div>ImportBox</div>;
        });

        const mockSetActive = vi.fn();

        render(
            <MockThemeActive active={{ action: 'import' }} setActive={mockSetActive}>
                <ActiveImportBox />
            </MockThemeActive>
        );

        mockClose!();

        expect(mockSetActive).toHaveBeenCalledWith();
    });
});
