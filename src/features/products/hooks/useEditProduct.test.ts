import { renderHook } from '@testing-library/react';
import { MockData } from '@tests/MockData';

import { useEditProduct } from '~/features/products/hooks/useEditProduct';
import type { ProductEditRequest } from '~/schema/productEdit';
import { editProductAction } from '~/server/actions/editProduct';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn<() => Promise<void>>() }));
vi.mock(import('~/features/products/hooks/useGetProducts'), () => ({ useGetProducts: () => refresh }));
vi.mock(import('~/server/actions/editProduct'));

const source = { group: 'Uogienės', name: 'Avietės' };
const expected = { parent: '', expiryToleranceDays: 0, image: '' };
const target = { ...source, ...expected };

describe('useEditProduct', () => {
    afterEach(() => vi.resetAllMocks());

    it.each([
        ['an image replacement', { ...target, image: `upload:${'a'.repeat(64)}` }, undefined],
        ['an expired image upload on rename', { ...target, name: 'Miško avietės' }, { imageUnavailable: true }],
        ['a move rejected as stale', { ...target, group: 'Kompotai' }, { conflict: true }],
    ] as const)('refreshes the catalog and surfaces the result of %s', async (_scenario, changes, saved) => {
        vi.mocked(editProductAction).mockResolvedValueOnce(saved);
        const { result } = renderHook(useEditProduct, { wrapper: MockData });
        const request: ProductEditRequest = { source, target: changes, expected };

        await expect(result.current(request)).resolves.toBe(saved);

        expect(editProductAction).toHaveBeenCalledExactlyOnceWith(request);
        expect(refresh).toHaveBeenCalledExactlyOnceWith();
    });

    it('leaves the catalog unchanged when the action fails', async () => {
        vi.mocked(editProductAction).mockRejectedValueOnce(new Error('Failed to save'));
        const { result } = renderHook(useEditProduct, { wrapper: MockData });

        await expect(result.current({ source, target, expected })).rejects.toThrow('Failed to save');

        expect(refresh).not.toHaveBeenCalled();
    });
});
