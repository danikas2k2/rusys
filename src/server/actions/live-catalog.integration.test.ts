import type { Db } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

import { CATALOG_SCHEMA_VERSION } from '~/common/catalog';
import { renameGroupAction, updateGroupAction } from '~/server/actions/groups';
import {
    getProductHistory,
    setAmountsAction,
    setAmountsBatchAction,
    transferAmountsAction,
} from '~/server/actions/products';
import { deleteVariantAction, renameVariantAction, updateVariantAction } from '~/server/actions/variants';
import { convertLegacyCatalog } from '~/server/catalogMigration';
import { $clients, $dbs, db, getClient } from '~/server/db';

vi.mock(import('~/server/auth/session'), () => {
    const profile = { sub: 'integration', name: 'Daiva', email: 'integration@example.test' };
    const read = async () => profile;
    return { requireSession: read };
});

const dbName = 'rusys_vitest_live_catalog';
const stock = { group: 'Trilitrai', name: 'Avietės', year: 26 };
const variant = '1l';
const base = { annual: true, review: false, image: '' };

describe('live catalog with MongoDB', () => {
    let mongo: MongoMemoryReplSet | undefined;
    let uri: string | undefined;
    let database: Db;
    let groupId: string;
    let variantId: string;

    beforeAll(async () => {
        mongo = await MongoMemoryReplSet.create({
            binary: { version: '8.2.6' },
            replSet: { count: 1, ip: '127.0.0.1', storageEngine: 'wiredTiger' },
        });
        uri = mongo.getUri();
        vi.stubEnv('DB', uri);
        vi.stubEnv('DB_NAME', dbName);
        await (
            await getClient(uri)
        )
            .db(dbName)
            .collection<{ _id: string; version: number }>('schemaMigrations')
            .insertOne({ _id: 'catalog', version: CATALOG_SCHEMA_VERSION });
        database = await db();
    }, 120_000);

    beforeEach(async () => {
        for (const collection of ['products', 'groups', 'variants']) {
            await database.collection(collection).deleteMany({});
        }
        const fixture = convertLegacyCatalog({
            groups: [{ group: stock.group, order: 0 }],
            variants: [{ group: stock.group, variant, order: 0 }],
            products: [
                {
                    group: stock.group,
                    name: stock.name,
                    years: [{ year: stock.year, amounts: [{ variant, amount: 2 }] }],
                },
            ],
        });
        groupId = fixture.groups[0]._id.toHexString();
        variantId = fixture.variants[0]._id.toHexString();
        for (const [collection, records] of Object.entries(fixture)) {
            await database.collection(collection).insertMany(records);
        }
    });

    afterAll(async () => {
        try {
            if (uri) {
                await $clients.get(uri)?.close();
                $clients.delete(uri);
                $dbs.delete(dbName);
            }
        } finally {
            vi.unstubAllEnvs();
            await mongo?.stop();
        }
    });

    it('returns committed category and variant IDs and refuses edits against reused names', async () => {
        const category = await updateGroupAction({ group: 'Nauja' }, null);
        const categoryId = category && 'id' in category ? category.id! : '';

        expect(categoryId).toMatch(/^[a-f0-9]{24}$/);

        const created = await updateVariantAction({ group: 'Nauja', groupId: categoryId, variant: 'Mažas' }, null);

        expect(created).toMatch(/^[a-f0-9]{24}$/);

        const id = created as string;
        const expected = { suffix: '', units: 'vnt' } as const;

        await renameVariantAction(
            { group: 'Nauja', groupId: categoryId, variant: 'Mažas', id, targetVariant: 'Senas' },
            expected
        );
        const replacement = await updateVariantAction({ group: 'Nauja', groupId: categoryId, variant: 'Mažas' }, null);

        expect(replacement).not.toBe(id);
        await expect(
            updateVariantAction({ group: 'Nauja', groupId: categoryId, variant: 'Mažas', id, suffix: 'X' }, expected)
        ).resolves.toEqual({ conflict: true });

        await renameGroupAction({ group: 'Nauja', id: categoryId, targetGroup: 'Pervadinta' }, base);
        await updateGroupAction({ group: 'Nauja' }, null);

        await expect(updateGroupAction({ group: 'Nauja', id: categoryId, review: true }, base)).resolves.toEqual({
            conflict: true,
        });
        await expect(database.collection('groups').findOne({ group: 'Nauja' })).resolves.toMatchObject({
            review: false,
        });
    });

    it('atomically applies the available consumption and rejects a competing overspend', async () => {
        const request = { ...stock, amounts: [{ variant, amount: -2, recycled: false }] };
        const results = await Promise.all([setAmountsAction(request, true), setAmountsAction(request, true)]);

        expect(results).toStrictEqual(expect.arrayContaining([undefined, { conflict: true }]));

        const stored = await database.collection('products').findOne({ groupId, name: stock.name });

        expect(stored?.years).toBeUndefined();
    });

    it('allows consuming existing stock of an archived variant while rejecting additions', async () => {
        await deleteVariantAction({ group: stock.group, variant });

        await expect(setAmountsAction({ ...stock, amounts: [{ variant, amount: 1 }] }, true)).resolves.toStrictEqual({
            conflict: true,
        });
        await expect(
            setAmountsAction({ ...stock, amounts: [{ variant, amount: -1, recycled: false }] }, true)
        ).resolves.toBeUndefined();
    });

    it('saves stock and reads history by product and variant IDs after both names are reused', async () => {
        const products = database.collection('products');
        const variants = database.collection('variants');
        const original = (await products.findOne({ groupId, name: stock.name }))!;
        const productId = original._id.toHexString();
        await products.updateOne({ _id: original._id }, { $set: { name: 'Pervadintos avietės' } });
        const replacement = await products.insertOne({ groupId, name: stock.name });
        await variants.updateOne({ groupId, variant }, { $set: { variant: '1000ml' } });
        await variants.insertOne({ groupId, variant, order: 1 });

        await expect(
            setAmountsAction({ ...stock, productId, amounts: [{ variant, variantId, amount: -1 }] }, true)
        ).resolves.toBeUndefined();
        await expect(products.findOne({ _id: original._id })).resolves.toMatchObject({
            years: [{ year: stock.year, amounts: [{ variantId, amount: 1 }] }],
        });
        await expect(products.findOne({ _id: replacement.insertedId })).resolves.not.toHaveProperty('years');
        await expect(getProductHistory({ ...stock, productId })).resolves.toMatchObject({
            updates: [{ name: 'Pervadintos avietės', amounts: [{ variant: '1000ml', variantId, amount: -1 }] }],
        });
    });

    it('reports an ID-based transfer conflict when another change consumes the selected balance', async () => {
        const products = database.collection('products');
        const source = (await products.findOne({ groupId, name: stock.name }))!;
        const target = await products.insertOne({ groupId, name: 'Braškės' });
        await setAmountsAction(
            { ...stock, productId: source._id.toHexString(), amounts: [{ variant, variantId, amount: -1 }] },
            true
        );

        await expect(
            transferAmountsAction({
                ...stock,
                productId: source._id.toHexString(),
                targetGroup: stock.group,
                targetName: 'Braškės',
                targetProductId: target.insertedId.toHexString(),
                amounts: [{ variant, variantId, amount: 2 }],
            })
        ).resolves.toStrictEqual({ conflict: true });
        await expect(products.findOne({ _id: target.insertedId })).resolves.not.toHaveProperty('years');
    });

    it('preserves stock when a transfer target category has been archived', async () => {
        const target = { group: 'Kompotai', name: 'Braškės' };
        const { insertedId } = await database
            .collection('groups')
            .insertOne({ group: target.group, order: 1, archivedAt: Date.now() });
        await database.collection('products').insertOne({ groupId: insertedId.toHexString(), name: target.name });

        await expect(
            transferAmountsAction({
                ...stock,
                targetGroup: target.group,
                targetName: target.name,
                amounts: [{ variant, amount: 2 }],
            })
        ).resolves.toStrictEqual({ conflict: true });
        await expect(database.collection('products').findOne({ groupId, name: stock.name })).resolves.toMatchObject({
            years: [{ year: stock.year, amounts: [{ variantId, amount: 2 }] }],
        });
    });

    it('merges concurrent additions against the latest balance', async () => {
        const request = { ...stock, amounts: [{ variant, amount: 1 }] };

        await expect(
            Promise.all([setAmountsAction(request, true), setAmountsAction(request, true)])
        ).resolves.toStrictEqual([undefined, undefined]);
        await expect(database.collection('products').findOne({ groupId, name: stock.name })).resolves.toMatchObject({
            years: [{ year: stock.year, amounts: [{ variantId, amount: 4 }] }],
        });
    });

    it('rejects quantity edits against an archived product', async () => {
        await database.collection('products').updateOne(
            { groupId, name: stock.name },
            {
                $set: { archivedAt: Date.now() },
            }
        );

        await expect(setAmountsAction({ ...stock, amounts: [{ variant, amount: 1 }] }, true)).resolves.toStrictEqual({
            conflict: true,
        });
    });

    it('rolls back an earlier year when a guarded batch conflicts in another year', async () => {
        const requests = [
            { ...stock, amounts: [{ variant, amount: 1 }] },
            { ...stock, year: 25, amounts: [{ variant, amount: -1, recycled: false }] },
        ];

        await expect(setAmountsBatchAction(requests, true)).resolves.toStrictEqual({ conflict: true });
        await expect(database.collection('products').findOne({ groupId, name: stock.name })).resolves.toMatchObject({
            years: [{ year: stock.year, amounts: [{ variantId, amount: 2 }] }],
        });
    });
});
