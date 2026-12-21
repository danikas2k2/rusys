import { SchemaError } from '~/schema';
import { renameVariantAction } from '~/server/actions/variants';
import { requireSession } from '~/server/auth/session';
import { findGroupId, findVariantIds, findVariantNames } from '~/server/data/catalogReferences';
import { seedProductCatalog } from '~/server/data/tests/productCatalog';
import { $all } from '~/server/data/tests/utils';
import { db, withinTransaction } from '~/server/db';

vi.mock(import('~/server/db'));
vi.mock(import('~/server/auth/session'));
vi.mock(import('~/server/data/years'));

describe('variant rename transaction', () => {
    beforeEach(async () => {
        vi.mocked(requireSession).mockResolvedValue({ sub: 'editor', name: 'Editor' });
        await seedProductCatalog(await db());
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        const database = await db();
        await database.collection('groups').deleteMany({});
        await database.collection('variants').deleteMany({});
        await database.collection('products').deleteMany({});
        await database.collection('recentChanges').deleteMany({});
        vi.clearAllMocks();
    });

    it('keeps the variant ID and leaves product references intact when renamed', async () => {
        const group = 'Daržovės';
        const variantId = await withinTransaction(async (session) => {
            const groupId = await findGroupId(group, session);
            return (await findVariantIds(groupId!, ['p'], session)).get('p');
        });
        const beforeProducts = await $all('products');

        await expect(renameVariantAction({ group, variant: 'p', targetVariant: 'new' })).resolves.toBeUndefined();
        await expect($all('products')).resolves.toStrictEqual(beforeProducts);
        expect(requireSession).toHaveBeenCalledExactlyOnceWith();
        expect(withinTransaction).toHaveBeenCalledTimes(2);
        await expect(withinTransaction((session) => findVariantNames([variantId!], session))).resolves.toStrictEqual(
            new Map([[variantId, 'new']])
        );
    });

    it('rejects an occupied target without rewriting product references', async () => {
        const beforeVariants = await $all('variants');
        const beforeProducts = await $all('products');

        await expect(renameVariantAction({ group: 'Daržovės', variant: 'p', targetVariant: 'd' })).rejects.toThrow(
            SchemaError.VariantAlreadyExists
        );

        await expect($all('variants')).resolves.toStrictEqual(beforeVariants);
        await expect($all('products')).resolves.toStrictEqual(beforeProducts);
    });
});
