import { getProductsFixture } from '@tests/fixtures';

import { SchemaError } from '~/schema';
import {
    deleteGroupOccurrences,
    deleteVariantOccurrences,
    moveProductOccurrences,
    renameGroupOccurrences,
    renameVariantOccurrences,
} from '~/server/data/common';
import { addProduct, getProducts } from '~/server/data/products';
import type { StoredProduct } from '~/server/data/productStorage';
import { productCatalogFixture, seedProductCatalog } from '~/server/data/tests/productCatalog';
import { getVariants, type StoredVariant } from '~/server/data/variants';
import * as variantData from '~/server/data/variants';
import { db, withinTransaction } from '~/server/db';

vi.mock(import('~/server/db'));

describe('catalog operations and stored references', () => {
    const vegetable = { group: 'Daržovės', name: 'Morkos' };
    const target = { targetGroup: 'Šaldyti', targetName: 'Šaldytos morkos' };

    beforeEach(async () => {
        await seedProductCatalog(await db(), [{ group: target.targetGroup, order: 3 }]);
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        const database = await db();
        await database.collection('products').deleteMany({});
        await database.collection('variants').deleteMany({});
        await database.collection('groups').deleteMany({});
    });

    it('moves a product with the same ID and remaps stock and history to the target category variant IDs', async () => {
        const database = await db();
        const groups = database.collection('groups');
        const products = database.collection<StoredProduct>('products');
        const variants = database.collection<StoredVariant>('variants');
        const oldGroup = await groups.findOne({ group: vegetable.group });
        const newGroup = await groups.findOne({ group: target.targetGroup });
        const initial = await products.findOne({ groupId: oldGroup!._id.toString(), name: vegetable.name });

        await expect(
            withinTransaction((session) => moveProductOccurrences({ ...vegetable, ...target }, session))
        ).resolves.toBe(true);

        const updated = await products.findOne({ _id: initial!._id });
        const movedVariants = await variants.find({ groupId: newGroup!._id.toString() }).toArray();
        const allowedIds = new Set(movedVariants.map(({ _id }) => _id.toString()));
        const quantities = [...(updated?.years ?? []), ...(updated?.updates ?? []).flatMap((record) => record.years)];

        expect(updated).toMatchObject({ groupId: newGroup!._id.toString(), name: target.targetName });
        expect(updated).not.toHaveProperty('group');
        expect(allowedIds.size).toBeGreaterThan(0);
        expect(quantities.flatMap(({ amounts }) => amounts).every(({ variantId }) => allowedIds.has(variantId))).toBe(
            true
        );

        const displayed = await productCatalogFixture(database).readAll();

        expect(displayed).toContainEqual({
            ...getProductsFixture()[2],
            group: target.targetGroup,
            name: target.targetName,
        });
    });

    it('rolls back a move if copying variant metadata fails', async () => {
        const database = await db();
        const before = await database.collection('products').find().toArray();
        const copy = vi.spyOn(variantData, 'copyVariants').mockRejectedValueOnce(new Error('Copy failed'));

        await expect(
            withinTransaction((session) => moveProductOccurrences({ ...vegetable, ...target }, session))
        ).rejects.toThrow('Copy failed');

        expect(copy).toHaveBeenCalledExactlyOnceWith(
            vegetable.group,
            target.targetGroup,
            expect.arrayContaining(['d', 'p', 'm']),
            expect.anything(),
            expect.objectContaining({ groupId: expect.any(String), targetGroupId: expect.any(String) })
        );
        await expect((await db()).collection('products').find().toArray()).resolves.toStrictEqual(before);
    });

    it('rejects moving a product with children', async () => {
        await withinTransaction((session) =>
            addProduct({ ...vegetable, name: 'Morkos (Zewa)', parent: vegetable.name }, session)
        );

        await expect(
            withinTransaction((session) => moveProductOccurrences({ ...vegetable, ...target }, session))
        ).rejects.toThrow(SchemaError.CannotMoveProductWithChildren);

        const displayed = await productCatalogFixture(await db()).readAll();

        expect(displayed).toContainEqual(expect.objectContaining(vegetable));
        expect(displayed).toContainEqual(
            expect.objectContaining({ group: vegetable.group, name: 'Morkos (Zewa)', parent: vegetable.name })
        );
    });

    it('renames a category without rewriting variants or products', async () => {
        const database = await db();
        const collection = database.collection('groups');
        const beforeGroup = await collection.findOne({ group: vegetable.group });
        const beforeProducts = await database.collection('products').find().toArray();
        const beforeVariants = await database.collection('variants').find().toArray();

        await expect(
            withinTransaction((session) =>
                renameGroupOccurrences(
                    {
                        group: vegetable.group,
                        targetGroup: 'Daržovėlės',
                    },
                    session
                )
            )
        ).resolves.toBe(true);

        await expect(collection.findOne({ _id: beforeGroup!._id })).resolves.toMatchObject({ group: 'Daržovėlės' });
        await expect(database.collection('products').find().toArray()).resolves.toStrictEqual(beforeProducts);
        await expect(database.collection('variants').find().toArray()).resolves.toStrictEqual(beforeVariants);

        const visible = await withinTransaction((session) => getProducts([], session));

        expect(visible).toContainEqual(expect.objectContaining({ ...vegetable, group: 'Daržovėlės' }));
    });

    it('renames a variant while preserving its historical references', async () => {
        const database = await db();
        const beforeProducts = await database.collection('products').find().toArray();

        await expect(
            withinTransaction((session) =>
                renameVariantOccurrences(
                    {
                        group: vegetable.group,
                        variant: 'd',
                        targetVariant: 'Du litrai',
                    },
                    session
                )
            )
        ).resolves.toBe(true);

        await expect(database.collection('products').find().toArray()).resolves.toStrictEqual(beforeProducts);

        const visible = await withinTransaction(getVariants);

        expect(visible).toContainEqual(
            expect.objectContaining({ group: vegetable.group, variant: 'Du litrai', used: true })
        );
    });

    it('archives a variant and category without deleting associated stock or history', async () => {
        const original = await (await db()).collection('products').find().toArray();

        await expect(
            withinTransaction((session) => deleteVariantOccurrences(vegetable.group, 'd', session))
        ).resolves.toBe(true);

        const variants = await withinTransaction(getVariants);

        expect(variants).not.toContainEqual(expect.objectContaining({ group: vegetable.group, variant: 'd' }));

        await expect(withinTransaction((session) => deleteGroupOccurrences(vegetable.group, session))).resolves.toBe(
            true
        );

        const visible = await withinTransaction((session) => getProducts([], session));

        expect(visible.some(({ group }) => group === vegetable.group)).toBe(false);
        await expect((await db()).collection('products').find().toArray()).resolves.toStrictEqual(original);
    });
});
