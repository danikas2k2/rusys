import { renderHook } from '@testing-library/react';
import { MockData } from '@tests/MockData';

import { CATALOG_CONFLICT } from '~/common/catalog';
import { useRenameVariant } from '~/features/variants/hooks/useRenameVariant';
import { trackFaroEvent } from '~/lib/observability/faro';
import { SchemaError } from '~/schema';
import { renameVariantAction } from '~/server/actions/variants';

vi.mock(import('~/server/actions/variants'));
vi.mock(import('~/lib/observability/faro'));
const refresh = vi.hoisted(() => vi.fn());
vi.mock(import('~/features/variants/hooks/useGetVariants'), () => ({ useGetVariants: () => refresh }));

describe('useRenameVariant', () => {
    afterEach(() => vi.clearAllMocks());

    it('refreshes the catalog and reports a guarded edit conflict', async () => {
        const request = { group: 'Trilitrai', variant: '1l', targetVariant: 'Litras' };
        const expected = { suffix: '', count: 1, units: 'l' } as const;
        vi.mocked(renameVariantAction).mockResolvedValueOnce(CATALOG_CONFLICT);
        const { result } = renderHook(() => useRenameVariant(), { wrapper: MockData });

        await expect(result.current(request, expected)).rejects.toThrow(SchemaError.ConcurrentEdit);
        expect(renameVariantAction).toHaveBeenCalledExactlyOnceWith(request, expected);
        expect(refresh).toHaveBeenCalledExactlyOnceWith();
    });

    it('propagates persistence failures and reports only static failure categories', async () => {
        const error = new Error('Sensitive persistence failure for Private group');
        vi.mocked(renameVariantAction).mockRejectedValueOnce(error);
        const { result } = renderHook(() => useRenameVariant(), { wrapper: MockData });

        await expect(
            result.current({ group: 'Private group', variant: 'Private variant', targetVariant: 'Private target' })
        ).rejects.toBe(error);

        expect(renameVariantAction).toHaveBeenCalledExactlyOnceWith({
            group: 'Private group',
            variant: 'Private variant',
            targetVariant: 'Private target',
        });
        expect(refresh).not.toHaveBeenCalled();
        expect(vi.mocked(trackFaroEvent).mock.calls).toStrictEqual([
            ['data_action', { entity: 'variant', action: 'rename', result: 'started' }],
            ['data_action', { entity: 'variant', action: 'rename', result: 'error' }],
        ]);
    });

    it('calls rename action', async () => {
        const { result } = renderHook(() => useRenameVariant(), { wrapper: MockData });
        await result.current({ group: 'Uogienės', variant: 'p', targetVariant: '1/2' });

        expect(renameVariantAction).toHaveBeenNthCalledWith(1, {
            group: 'Uogienės',
            variant: 'p',
            targetVariant: '1/2',
        });
        expect(renameVariantAction).toHaveBeenCalledTimes(1);
        expect(refresh).toHaveBeenCalledExactlyOnceWith();
    });

    it.each`
        title                  | group         | variant | newVariant
        ${'same variant'}      | ${'Uogienės'} | ${'p'}  | ${'p'}
        ${'empty group'}       | ${''}         | ${'p'}  | ${'1/2'}
        ${'empty variant'}     | ${'Uogienės'} | ${''}   | ${'1/2'}
        ${'empty new variant'} | ${'Uogienės'} | ${'p'}  | ${''}
    `(
        'does not call rename action with $title',
        async ({ group, variant, newVariant }: { group: string; variant: string; newVariant: string }) => {
            const { result } = renderHook(() => useRenameVariant(), { wrapper: MockData });
            await result.current({ group, variant, targetVariant: newVariant });

            expect(renameVariantAction).not.toHaveBeenCalled();
        }
    );
});
