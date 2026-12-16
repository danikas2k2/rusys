import { MongoServerError } from 'mongodb';

import { reportCatalogConflict } from '~/server/data/catalogConflict';

describe('guarded catalog writes', () => {
    it('rechecks the edit in a fresh transaction after a lock timeout', async () => {
        const timeout = new MongoServerError({ code: 24, message: 'Lock timeout' });
        const mutate = vi.fn().mockRejectedValueOnce(timeout).mockResolvedValueOnce('saved');

        await expect(reportCatalogConflict(true, mutate)).resolves.toBe('saved');

        expect(mutate).toHaveBeenCalledTimes(2);
    });

    it('retries a transaction marked transient by MongoDB', async () => {
        const transient = new MongoServerError({ code: 251, message: 'Transaction is aborted' });
        transient.addErrorLabel('TransientTransactionError');
        const mutate = vi.fn().mockRejectedValueOnce(transient).mockResolvedValueOnce('saved');

        await expect(reportCatalogConflict(true, mutate)).resolves.toBe('saved');

        expect(mutate).toHaveBeenCalledTimes(2);
    });

    it('reports a conflict after a bounded set of retries', async () => {
        const conflict = new MongoServerError({ code: 112, message: 'Write conflict' });
        const mutate = vi.fn().mockRejectedValue(conflict);

        await expect(reportCatalogConflict(true, mutate)).resolves.toStrictEqual({ conflict: true });

        expect(mutate).toHaveBeenCalledTimes(4);
    });

    it('keeps an ambiguous commit visible without repeating the write', async () => {
        const ambiguous = new MongoServerError({ message: 'Commit unconfirmed' });
        ambiguous.addErrorLabel('UnknownTransactionCommitResult');
        const mutate = vi.fn().mockRejectedValue(ambiguous);

        await expect(reportCatalogConflict(true, mutate)).rejects.toBe(ambiguous);

        expect(mutate).toHaveBeenCalledExactlyOnceWith();
    });
});
