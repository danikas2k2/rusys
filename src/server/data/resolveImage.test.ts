import { MongoServerError } from 'mongodb';

import { classifyImage, deleteImages, saveImage } from '~/server/data/images';
import { resolveImage, withDeferredImageDeletion } from '~/server/data/resolveImage';

vi.mock(import('~/server/data/images'));

describe('transactional image replacement', () => {
    beforeEach(() => {
        vi.mocked(saveImage).mockResolvedValue('/images/new-photo.png');
        vi.mocked(classifyImage).mockResolvedValue({ image: '/images/new-thumb.png', photo: '/images/new-photo.png' });
    });

    afterEach(() => vi.clearAllMocks());

    it('removes the previous files after a successful save', async () => {
        await withDeferredImageDeletion(async (defer) => {
            await expect(
                resolveImage('data:image/png;base64,A', '/images/old.png', '/images/old-photo.png', defer)
            ).resolves.toStrictEqual({ image: '/images/new-thumb.png', photo: '/images/new-photo.png' });
            expect(deleteImages).not.toHaveBeenCalled();
        });

        expect(deleteImages).toHaveBeenCalledWith('/images/old.png');
        expect(deleteImages).toHaveBeenCalledWith('/images/old-photo.png');
        expect(deleteImages).toHaveBeenCalledTimes(2);
    });

    it('retains the old files and removes both new files on rollback', async () => {
        const failure = new Error('Write rejected');

        await expect(
            withDeferredImageDeletion(async (defer) => {
                await resolveImage('data:image/png;base64,A', '/images/old.png', undefined, defer);
                throw failure;
            })
        ).rejects.toBe(failure);

        expect(deleteImages).toHaveBeenCalledWith('/images/new-thumb.png');
        expect(deleteImages).toHaveBeenCalledWith('/images/new-photo.png');
        expect(deleteImages).toHaveBeenCalledTimes(2);
    });

    it('retains both copies when MongoDB cannot confirm the commit outcome', async () => {
        const failure = new MongoServerError({ message: 'Commit unconfirmed' });
        failure.addErrorLabel('UnknownTransactionCommitResult');

        await expect(
            withDeferredImageDeletion(async (defer) => {
                await resolveImage('data:image/png;base64,A', '/images/old.png', undefined, defer);
                throw failure;
            })
        ).rejects.toBe(failure);

        expect(deleteImages).not.toHaveBeenCalled();
    });
});
