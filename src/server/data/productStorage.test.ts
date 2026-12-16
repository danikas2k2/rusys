import { productFilter, storedProducts } from '~/server/data/productStorage';
import { db, withinTransaction } from '~/server/db';

vi.mock(import('~/server/db'));

describe('product reference lookup', () => {
    afterEach(async () => {
        await (await db()).dropDatabase();
    });

    it('resolves a category name to its stable ID and never matches a product when the category is missing', async () => {
        const { insertedId } = await (await db()).collection('groups').insertOne({ group: 'Uogienės', order: 0 });
        const products = await storedProducts();
        await products.insertOne({ groupId: insertedId.toString(), name: 'Avietės' });

        await expect(
            withinTransaction(async (session) =>
                products.findOne(await productFilter('Uogienės', 'Avietės', session), { session })
            )
        ).resolves.toMatchObject({ groupId: insertedId.toString(), name: 'Avietės' });
        await expect(
            withinTransaction(async (session) =>
                products.findOne(await productFilter('Nėra', 'Avietės', session), { session })
            )
        ).resolves.toBeNull();
    });
});
