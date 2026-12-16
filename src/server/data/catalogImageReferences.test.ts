import { rewriteImageReferences } from '~/server/data/catalogImageReferences';

describe('rewriteImageReferences', () => {
    it('preserves empty and unchanged variant image references without copying the record', async () => {
        const record = { variantImages: { empty: '', existing: '/images/existing.png' } };
        const rewrite = vi.fn(async (url: string) => url);

        await expect(rewriteImageReferences(record, rewrite)).resolves.toBe(record);
        expect(rewrite).toHaveBeenCalledExactlyOnceWith('/images/existing.png', ['variantImages', 'existing']);
    });
});
