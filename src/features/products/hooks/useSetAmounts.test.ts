import { renderHook } from '@testing-library/react';
import { MockData } from '@tests/MockData';

import { CATALOG_CONFLICT } from '~/common/catalog';
import { useSetAmounts } from '~/features/products/hooks/useSetAmounts';
import { SchemaError } from '~/schema';
import { setAmountsAction, setAmountsBatchAction } from '~/server/actions/products';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock(import('~/server/actions/products'));
vi.mock(import('~/features/products/hooks/useGetProducts'), () => ({ useGetProducts: () => refresh }));

describe('useSetAmounts', () => {
    afterEach(() => vi.clearAllMocks());

    it.each([false, true])('refreshes after a guarded stock conflict (batch: %s)', async (batch) => {
        const request = { group: 'Trilitrai', name: 'Avietės', year: 26, amounts: [{ variant: '1l', amount: -2 }] };
        const requests = [request, { ...request, year: 25 }];
        const action = batch ? setAmountsBatchAction : setAmountsAction;
        vi.mocked(action).mockResolvedValueOnce(CATALOG_CONFLICT);
        const { result } = renderHook(() => useSetAmounts(), { wrapper: MockData });

        await expect(result.current(batch ? requests : request, true)).rejects.toThrow(SchemaError.ConcurrentEdit);
        expect(action).toHaveBeenCalledExactlyOnceWith(batch ? requests : request, true);
        expect(refresh).toHaveBeenCalledExactlyOnceWith();
    });

    it('submits multiple years together and refreshes after success', async () => {
        const { result } = renderHook(() => useSetAmounts(), { wrapper: MockData });
        const requests = [
            { group: 'Uogienės', name: 'Avietės', year: 23, amounts: [{ variant: 'p', amount: -1 }] },
            { group: 'Uogienės', name: 'Avietės', year: 24, amounts: [{ variant: 'p', amount: -2, recycled: true }] },
        ];

        await result.current(requests);

        expect(setAmountsBatchAction).toHaveBeenCalledWith(requests);
        expect(setAmountsAction).not.toHaveBeenCalled();
        expect(refresh).toHaveBeenCalledExactlyOnceWith();
    });

    it('ignores an empty batch', async () => {
        const { result } = renderHook(() => useSetAmounts(), { wrapper: MockData });
        await result.current([]);

        expect(setAmountsBatchAction).not.toHaveBeenCalled();
        expect(refresh).not.toHaveBeenCalled();
    });

    it('propagates a failed batch without refreshing', async () => {
        const error = new Error('Save failed');
        vi.mocked(setAmountsBatchAction).mockRejectedValueOnce(error);
        const { result } = renderHook(() => useSetAmounts(), { wrapper: MockData });
        const requests = [
            { group: 'Uogienės', name: 'Avietės', year: 23, amounts: [{ variant: 'p', amount: -1 }] },
            { group: 'Uogienės', name: 'Avietės', year: 24, amounts: [{ variant: 'p', amount: -1 }] },
        ];

        await expect(result.current(requests)).rejects.toThrow('Save failed');
        expect(refresh).not.toHaveBeenCalled();
    });

    it('calls update action', async () => {
        const { result } = renderHook(() => useSetAmounts(), { wrapper: MockData });
        await result.current({ group: 'Uogienės', name: 'Avietės', year: 25, amounts: [{ variant: 'p', amount: 1 }] });

        expect(setAmountsAction).toHaveBeenNthCalledWith(1, {
            group: 'Uogienės',
            name: 'Avietės',
            year: 25,
            amounts: [{ variant: 'p', amount: 1 }],
            comment: undefined,
        });
    });

    it('passes the comment through with the stock changes', async () => {
        const { result } = renderHook(() => useSetAmounts(), { wrapper: MockData });
        await result.current({
            group: 'Uogienės',
            name: 'Avietės',
            year: 25,
            amounts: [{ variant: 'p', amount: 1 }],
            comment: 'Correction',
        });

        expect(setAmountsAction).toHaveBeenNthCalledWith(1, {
            group: 'Uogienės',
            name: 'Avietės',
            year: 25,
            amounts: [{ variant: 'p', amount: 1 }],
            comment: 'Correction',
        });
    });

    it('calls update action with zero year (non-annual)', async () => {
        const { result } = renderHook(() => useSetAmounts(), { wrapper: MockData });
        await result.current({ group: 'Uogienės', name: 'Avietės', year: 0, amounts: [{ variant: 'p', amount: -1 }] });

        expect(setAmountsAction).toHaveBeenNthCalledWith(1, {
            group: 'Uogienės',
            name: 'Avietės',
            year: 0,
            amounts: [{ variant: 'p', amount: -1 }],
            comment: undefined,
        });
    });

    it('does not call update action with blank name', async () => {
        const { result } = renderHook(() => useSetAmounts(), { wrapper: MockData });
        await result.current({ group: 'Uogienės', name: '', year: 25, amounts: [{ variant: 'p', amount: 1 }] });

        expect(setAmountsAction).not.toHaveBeenCalled();
    });

    it('does not call update action with blank group', async () => {
        const { result } = renderHook(() => useSetAmounts(), { wrapper: MockData });
        await result.current({ group: '', name: 'Avietės', year: 25, amounts: [{ variant: 'p', amount: 1 }] });

        expect(setAmountsAction).not.toHaveBeenCalled();
    });
});
