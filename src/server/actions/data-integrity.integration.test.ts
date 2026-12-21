import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createScenarioData, currentYear } from '@tests/fixtures/data';

import JSZip from 'jszip';
import type { Db, WithId } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

import { GET as readCatalogReadiness } from '~/app/api/health/ready/route';
import { CATALOG_SCHEMA_VERSION } from '~/common/catalog';
import { SchemaError, type Product, type Variant } from '~/schema';
import { exportArchive, importArchive } from '~/server/actions/archive';
import { editProductAction } from '~/server/actions/editProduct';
import { renameGroupAction, updateGroupAction } from '~/server/actions/groups';
import {
    addProductAction,
    applyReviewAction,
    getProductHistory,
    getProductsAction,
    moveConsumedToRecycledAction,
    moveProductAction,
    redoProductAction,
    setAmountsAction,
    setAmountsBatchAction,
    setProductImageAction,
    setProductRemovingAction,
    setVariantImageAction,
    transferAmountsAction,
    undoProductAction,
} from '~/server/actions/products';
import { getSummaryHistory, readProductConsumptionYears, readProductSummary } from '~/server/actions/summary';
import {
    copyVariantAction,
    deleteVariantAction,
    getVariantsAction,
    renameVariantAction,
    reorderVariantsAction,
    updateVariantAction,
} from '~/server/actions/variants';
import { convertLegacyCatalog } from '~/server/catalogMigration';
import { CATALOG_CHANGES_COLLECTION } from '~/server/data/catalogChanges';
import { importEverything } from '~/server/data/import';
import { productDisplayStages, type StoredProduct } from '~/server/data/productStorage';
import { $clients, $dbs, db, getClient } from '~/server/db';

vi.mock(import('~/server/auth/session'), () => ({
    requireSession: async () => ({ email: 'integration@example.test' }),
}));

const { imageDirectory } = vi.hoisted(() => ({ imageDirectory: { path: '' } }));
vi.mock(import('~/server/data/imagePaths'), async (original) => ({
    ...(await original()),
    get IMAGES_DIR() {
        return imageDirectory.path;
    },
}));

const source = { group: 'Uogienės', name: 'Avietės' };
const stock = { ...source, year: currentYear };
const jar = 'Stiklainis';
const largeJar = 'Didelis indelis';
const dbName = 'rusys_vitest_integrity';

describe('catalog integrity with MongoDB', () => {
    let mongo: MongoMemoryReplSet | undefined;
    let uri: string | undefined;
    let database: Db;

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
        imageDirectory.path = await mkdtemp(path.join(tmpdir(), 'rusys-import-test-'));
    }, 120_000);

    beforeEach(async () => {
        const migrated = convertLegacyCatalog(createScenarioData('annual'));
        for (const [collectionName, records] of Object.entries(migrated)) {
            const collection = database.collection(collectionName);
            await collection.deleteMany({});
            await collection.insertMany(records);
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
            if (imageDirectory.path) {
                await rm(imageDirectory.path, { recursive: true, force: true });
            }
        }
    });

    it('rejects a stale product editor snapshot and commits a rebased rename with its settings', async () => {
        const expected = { parent: '', expiryToleranceDays: 0, image: '' };
        const products = productCollection();
        const original = await products.findOne(await productKey(source));
        await products.updateOne(await productKey(source), { $set: { expiryToleranceDays: 14 } });
        const target = { ...source, name: 'Miško avietės', parent: '', expiryToleranceDays: 14 };
        const changes = database.collection(CATALOG_CHANGES_COLLECTION);
        const detail = { kind: 'product-updated', name: target.name };
        const records = await changes.countDocuments({ detail });

        await expect(editProductAction({ source, target, expected })).resolves.toStrictEqual({ conflict: true });
        await expect(products.findOne(await productKey(source))).resolves.toMatchObject({ expiryToleranceDays: 14 });
        await expect(products.findOne(await productKey(target))).resolves.toBeNull();
        await expect(changes.countDocuments({ detail })).resolves.toBe(records);

        await expect(
            editProductAction({
                source,
                target: { ...target, expiryToleranceDays: 21 },
                expected: { ...expected, expiryToleranceDays: 14 },
            })
        ).resolves.toBeUndefined();
        await expect(products.findOne(await productKey(source))).resolves.toBeNull();
        await expect(products.findOne(await productKey(target))).resolves.toMatchObject({
            _id: original?._id,
            groupId: original?.groupId,
            expiryToleranceDays: 21,
        });
        await expect(changes.countDocuments({ detail })).resolves.toBe(records + 1);
    });

    it('rolls back a rename and its catalog event when another setting in the save is invalid', async () => {
        const expected = { parent: '', expiryToleranceDays: 0, image: '' };
        const target = {
            ...source,
            name: 'Neišsaugotas pavadinimas',
            parent: 'Nėra tokio produkto',
            expiryToleranceDays: 14,
        };

        await expect(editProductAction({ source, target, expected })).rejects.toThrow(SchemaError.RequestFailed);

        const products = productCollection();

        await expect(readProduct(source)).resolves.toMatchObject(source);
        await expect(products.findOne(await productKey(target))).resolves.toBeNull();
        await expect(
            database.collection(CATALOG_CHANGES_COLLECTION).countDocuments({ 'detail.name': target.name })
        ).resolves.toBe(0);
    });

    it('serializes concurrent parent changes that would otherwise create a cycle', async () => {
        const products = productCollection();
        const sibling = { group: source.group, name: 'Miško avietės' };
        await products.insertOne(await productKey(sibling));
        const expected = { parent: '', expiryToleranceDays: 0, image: '' };

        const results = await Promise.allSettled([
            editProductAction({ source, expected, target: { ...source, ...expected, parent: sibling.name } }),
            editProductAction({ source: sibling, expected, target: { ...sibling, ...expected, parent: source.name } }),
        ]);

        expect(results.filter((result) => result.status === 'fulfilled' && result.value === undefined)).toHaveLength(1);

        const hierarchy = await products
            .find({ groupId: await groupId(source.group), name: { $in: [source.name, sibling.name] } })
            .toArray();

        const children = hierarchy.filter(({ parentId }) => parentId);

        expect(children).toHaveLength(1);
        expect(children[0].parentId).toBe(hierarchy.find(({ _id }) => !_id.equals(children[0]._id))?._id.toHexString());
    });

    function productCollection() {
        return database.collection<StoredProduct>('products');
    }

    function variantCollection() {
        return database.collection<Omit<Variant, 'group'> & { groupId: string }>('variants');
    }

    async function groupId(group: string) {
        return (await database.collection('groups').findOne({ group }))!._id.toHexString();
    }

    async function productKey({ group, name }: { group: string; name: string }) {
        return { groupId: await groupId(group), name };
    }

    async function variantKey({ group, variant }: { group: string; variant: string }) {
        return { groupId: await groupId(group), variant };
    }

    async function readProduct(identity: { group: string; name: string }) {
        return productCollection()
            .aggregate<WithId<Product>>([{ $match: await productKey(identity) }, ...productDisplayStages()])
            .next();
    }

    async function variantId(group: string, label: string) {
        return (await variantCollection().findOne(await variantKey({ group, variant: label })))!._id.toHexString();
    }

    function consumptionPeriod(time: number) {
        const date = new Date(time);
        return date.getUTCFullYear() - 2000 - (date.getUTCMonth() < 8 ? 1 : 0);
    }

    async function catalog() {
        return Promise.all(
            ['groups', 'variants', 'products'].map((name) =>
                database.collection(name).find().sort({ _id: 1 }).toArray()
            )
        );
    }

    it('reports readiness through the application connection with a populated or empty groups collection', async () => {
        const populated = await readCatalogReadiness();

        expect(populated.status).toBe(200);
        await expect(populated.json()).resolves.toStrictEqual({ status: 'ready' });

        await database.collection('groups').deleteMany({});
        const empty = await readCatalogReadiness();

        expect(empty.status).toBe(200);
        await expect(empty.json()).resolves.toStrictEqual({ status: 'ready' });
    });

    it.each([
        { targetGroup: source.group, targetName: 'Braškės', original: [] },
        { targetGroup: 'Daržovės', targetName: 'Morkos', original: [{ variant: 'Kilogramas', amount: 1 }] },
    ])(
        'transfers stock to $targetGroup/$targetName and preserves variant metadata',
        async ({ targetGroup, targetName, original }) => {
            await transferAmountsAction({ ...stock, targetGroup, targetName, amounts: [{ variant: jar, amount: 3 }] });

            const from = await readProduct(source);
            const to = await readProduct({ group: targetGroup, name: targetName });

            expect(from?.years).toStrictEqual([{ year: currentYear - 1, amounts: [{ variant: jar, amount: 2 }] }]);

            const targetAmounts = to?.years
                ?.filter(({ year }) => year === currentYear)
                .flatMap(({ amounts }) => amounts);

            expect(targetAmounts).toStrictEqual(expect.arrayContaining([...original, { variant: jar, amount: 3 }]));
            expect(targetAmounts).toHaveLength(original.length + 1);
            await expect(
                variantCollection().findOne(await variantKey({ group: targetGroup, variant: jar }))
            ).resolves.toMatchObject({
                count: 1,
                units: 'vnt',
            });
            await expect(
                variantCollection().countDocuments(await variantKey({ group: source.group, variant: jar }))
            ).resolves.toBe(1);
        }
    );

    it.each([
        {
            title: 'one removal exceeds the balance',
            requested: [{ variant: jar, amount: -5, recycled: false }],
            applied: [{ variant: jar, amount: -3, recycled: false }],
        },
        {
            title: 'several removals share the available balance and a same-edit addition',
            requested: [
                { variant: jar, amount: -2, recycled: false },
                { variant: jar, amount: -5, recycled: true },
                { variant: jar, amount: 1 },
                { variant: jar, amount: -1 },
            ],
            applied: [
                { variant: jar, amount: -2, recycled: false },
                { variant: jar, amount: -2, recycled: true },
                { variant: jar, amount: 1 },
            ],
        },
    ])('records the actual stock changes when $title', async ({ requested, applied }) => {
        const original = await readProduct(source);
        const remainingYears = original?.years?.filter(({ year }) => year !== stock.year);

        await setAmountsAction({ ...stock, amounts: requested });

        const saved = await readProduct(source);

        expect(saved?.years).toStrictEqual(remainingYears);
        expect(saved?.updates).toHaveLength(1);
        expect(saved?.updates?.[0].years).toStrictEqual([{ year: stock.year, amounts: applied }]);

        await undoProductAction(stock);

        const undone = await readProduct(source);

        expect(undone?.years).toStrictEqual(original?.years);
        expect(undone?.updates).toStrictEqual([]);
        expect(undone?.undates).toStrictEqual(saved?.updates);

        await redoProductAction(stock);

        await expect(readProduct(source)).resolves.toStrictEqual(saved);
    });

    it.each([0, Date.UTC(2027, 0, 1)])('consumes duplicate rows for expiry %s as one batch', async (expiresAt) => {
        const products = productCollection();
        const otherBatch = { variant: jar, amount: 4, expiresAt: expiresAt + 1000 };
        const jarId = await variantId(source.group, jar);
        await products.updateOne(await productKey(source), {
            $set: {
                years: [
                    {
                        year: stock.year,
                        amounts: [
                            { variantId: jarId, amount: 1, expiresAt },
                            { variantId: jarId, amount: 2, expiresAt },
                            { variantId: jarId, amount: otherBatch.amount, expiresAt: otherBatch.expiresAt },
                        ],
                    },
                ],
            },
        });

        await setAmountsAction({ ...stock, amounts: [{ variant: jar, amount: -5, expiresAt }] });

        const saved = await readProduct(source);

        expect(saved?.years).toStrictEqual([{ year: stock.year, amounts: [otherBatch] }]);
        expect(saved?.updates?.[0].years).toStrictEqual([
            { year: stock.year, amounts: [{ variant: jar, amount: -3, expiresAt }] },
        ]);

        await undoProductAction(stock);

        const undone = await readProduct(source);

        expect(undone?.years).toStrictEqual([
            { year: stock.year, amounts: [otherBatch, { variant: jar, amount: 3, expiresAt }] },
        ]);

        await redoProductAction(stock);

        await expect(readProduct(source)).resolves.toStrictEqual(saved);
    });

    it('keeps the stock and history intact when there is nothing to remove from a batch', async () => {
        const before = await catalog();

        await expect(
            setAmountsAction({ ...stock, amounts: [{ variant: jar, amount: -5, home: true, recycled: false }] })
        ).rejects.toThrow(SchemaError.RequestFailed);
        await expect(catalog()).resolves.toStrictEqual(before);
    });

    it('rolls back a multi-year edit when a later change cannot remove any stock', async () => {
        const before = await catalog();

        await expect(
            setAmountsBatchAction([
                { ...stock, amounts: [{ variant: jar, amount: -5 }] },
                { ...stock, year: stock.year - 1, amounts: [{ variant: largeJar, amount: -5 }] },
            ])
        ).rejects.toThrow(SchemaError.RequestFailed);
        await expect(catalog()).resolves.toStrictEqual(before);
    });

    it('leaves stock and variants untouched when a transfer exceeds the balance', async () => {
        const before = await catalog();

        await expect(
            transferAmountsAction({
                ...stock,
                targetGroup: 'Daržovės',
                targetName: 'Morkos',
                amounts: [{ variant: jar, amount: 4 }],
            })
        ).rejects.toThrow(SchemaError.RequestFailed);
        await expect(catalog()).resolves.toStrictEqual(before);
    });

    it.each([
        {
            title: 'reduces stock without consumption',
            changes: [{ variant: jar, amount: -1 }],
            balance: 2,
            summary: [],
        },
        {
            title: 'adds stock and records discarded amounts',
            changes: [
                { variant: jar, amount: 2 },
                { variant: jar, amount: -1, recycled: true },
            ],
            balance: 4,
            summary: [{ variant: jar, amount: 1, recycled: true }],
        },
        {
            title: 'updates two variants in one action',
            changes: [
                { variant: jar, amount: -1, recycled: false },
                { variant: largeJar, amount: -2, recycled: true },
            ],
            balance: 2,
            summary: [
                { variant: jar, amount: 1, recycled: false },
                { variant: largeJar, amount: 2, recycled: true },
            ],
        },
    ])('$title', async ({ changes, balance, summary }) => {
        await productCollection().updateOne(await productKey(source), {
            $push: { 'years.1.amounts': { variantId: await variantId(source.group, largeJar), amount: 4 } },
        });
        await setAmountsAction({ ...stock, amounts: changes });
        const saved = await readProduct(source);
        const update = saved?.updates?.[0];

        expect(saved?.years?.find(({ year }) => year === currentYear)?.amounts).toStrictEqual([
            { variant: jar, amount: balance },
            { variant: largeJar, amount: changes[1]?.variant === largeJar ? 2 : 4 },
        ]);
        expect(saved?.updates).toHaveLength(1);
        expect(update?.years[0]?.amounts).toStrictEqual(changes);

        const totals = await readProductSummary({ ...source, year: consumptionPeriod(update!.time) });
        const byVariant = (a: { variant: string }, b: { variant: string }) => a.variant.localeCompare(b.variant);

        expect(totals.toSorted(byVariant)).toStrictEqual(summary.toSorted(byVariant));
    });

    it('reclassifies part of a consumed entry without changing the remaining stock', async () => {
        await setAmountsAction({ ...stock, amounts: [{ variant: jar, amount: -2, recycled: false }] });
        const { updates } = await getProductHistory(stock);
        const consumed = updates[0]!;

        expect(consumed.sessionId).toStrictEqual(expect.any(String));

        await moveConsumedToRecycledAction({ ...stock, variant: jar, amount: 1, sourceSessionId: consumed.sessionId! });
        const saved = await readProduct(source);
        const period = { ...source, year: consumptionPeriod(consumed.time) };

        expect(saved?.updates).toHaveLength(2);
        expect(saved?.years?.find(({ year }) => year === currentYear)?.amounts).toStrictEqual([
            { variant: jar, amount: 1 },
        ]);
        await expect(readProductSummary(period)).resolves.toStrictEqual(
            expect.arrayContaining([
                { variant: jar, amount: 1, recycled: false },
                { variant: jar, amount: 1, recycled: true },
            ])
        );

        const history = await getSummaryHistory(period);

        expect(history.updates.flatMap(({ amounts }) => amounts)).toStrictEqual(
            expect.arrayContaining([
                { variant: jar, amount: -1, recycled: false },
                { variant: jar, amount: -1, recycled: true },
            ])
        );
    });

    it('renames a category while keeping product and variant references intact', async () => {
        const targetGroup = 'Uogų uogienės';
        const original = await database.collection('groups').findOne({ group: source.group });
        const references = (await catalog()).slice(1);
        await renameGroupAction({ group: source.group, targetGroup });

        await expect(database.collection('groups').findOne({ group: targetGroup })).resolves.toMatchObject({
            _id: original?._id,
        });
        expect((await catalog()).slice(1)).toStrictEqual(references);
        await expect(readProduct({ group: targetGroup, name: source.name })).resolves.toMatchObject({
            group: targetGroup,
            name: source.name,
        });
    });

    it('persists the selected category options when creating a category', async () => {
        const group = 'Uogų atsargos';
        await updateGroupAction({ group, annual: false, review: true });

        await expect(database.collection('groups').findOne({ group })).resolves.toMatchObject({
            annual: false,
            review: true,
        });
    });

    it('preserves variant display metadata through creation, rename, and reorder', async () => {
        const group = source.group;
        await updateVariantAction({ group, variant: 'Šeimyninis stiklainis', count: 4, suffix: 'pak.', units: 'vnt' });
        await renameVariantAction({ group, variant: 'Šeimyninis stiklainis', targetVariant: 'Dovanų rinkinys' });
        await reorderVariantsAction({ group, variants: { 'Dovanų rinkinys': 0, [jar]: 1, [largeJar]: 2 } });
        await deleteVariantAction({ group, variant: largeJar });

        const { variants } = await getVariantsAction();

        expect(variants.filter((variant) => variant.group === group).map((variant) => variant.variant)).toStrictEqual([
            'Dovanų rinkinys',
            jar,
        ]);
        expect(
            variants.find((variant) => variant.group === group && variant.variant === 'Dovanų rinkinys')
        ).toMatchObject({
            count: 4,
            suffix: 'pak.',
            units: 'vnt',
        });
        await expect(
            variantCollection().findOne(await variantKey({ group, variant: largeJar }))
        ).resolves.toMatchObject({
            archivedAt: expect.any(Number),
        });
    });

    it('renames a variant while preserving its stock references', async () => {
        const targetVariant = 'Vienas stiklainis';
        const original = await variantCollection().findOne(await variantKey({ group: source.group, variant: jar }));
        const originalProduct = await productCollection().findOne(await productKey(source));
        await renameVariantAction({ group: source.group, variant: jar, targetVariant });
        const saved = await readProduct(source);

        expect(saved?.years?.map(({ amounts }) => amounts)).toStrictEqual([
            [{ variant: targetVariant, amount: 2 }],
            [{ variant: targetVariant, amount: 3 }],
        ]);
        await expect(productCollection().findOne(await productKey(source))).resolves.toStrictEqual(originalProduct);
        await expect(
            variantCollection().countDocuments(await variantKey({ group: source.group, variant: jar }))
        ).resolves.toBe(0);
        await expect(
            variantCollection().findOne(await variantKey({ group: source.group, variant: targetVariant }))
        ).resolves.toMatchObject({
            _id: original?._id,
            count: 1,
            units: 'vnt',
        });
    });

    it('copies a variant definition without modifying the source', async () => {
        const identity = { group: source.group, variant: largeJar };
        const before = await variantCollection().findOne(await variantKey(identity));
        await copyVariantAction({ ...identity, targetGroup: 'Daržovės' });

        await expect(variantCollection().findOne(await variantKey(identity))).resolves.toStrictEqual(before);
        await expect(
            variantCollection().findOne(await variantKey({ ...identity, group: 'Daržovės' }))
        ).resolves.toMatchObject({
            count: 1,
            units: 'vnt',
        });
    });

    it('moves a product with its ID and remaps stock, history, and images to the target category', async () => {
        const target = { group: 'Daržovės', name: source.name };
        const sourceJarId = await variantId(source.group, jar);
        const sourceHistoryId = await variantId(source.group, largeJar);
        const sameGroupParent = await readProduct({ group: source.group, name: 'Braškės' });
        const original = await productCollection().findOne(await productKey(source));
        const history = (id: string, time: number) => [
            { time, years: [{ year: currentYear, amounts: [{ variantId: id, amount: -1, recycled: false }] }] },
        ];
        await productCollection().updateOne(await productKey(source), {
            $set: {
                parentId: sameGroupParent!._id.toHexString(),
                updates: history(sourceHistoryId, 100),
                undates: history(sourceHistoryId, 101),
                variantImages: { [sourceHistoryId]: '/images/thumbnail.png' },
                variantPhotos: { [sourceHistoryId]: '/images/photo.png' },
                variantImagesChecked: { [sourceHistoryId]: true },
            },
        });

        await moveProductAction({ ...source, targetGroup: target.group });

        const targetJarId = await variantId(target.group, jar);
        const targetHistoryId = await variantId(target.group, largeJar);
        const targetKey = await productKey(target);
        const moved = await productCollection().findOne(targetKey);

        expect(targetJarId).not.toBe(sourceJarId);
        expect(targetHistoryId).not.toBe(sourceHistoryId);
        expect(moved).toMatchObject({
            ...targetKey,
            _id: original?._id,
            years: [
                { year: currentYear - 1, amounts: [{ variantId: targetJarId, amount: 2 }] },
                { year: currentYear, amounts: [{ variantId: targetJarId, amount: 3 }] },
            ],
            updates: history(targetHistoryId, 100),
            undates: history(targetHistoryId, 101),
            variantImages: { [targetHistoryId]: '/images/thumbnail.png' },
            variantPhotos: { [targetHistoryId]: '/images/photo.png' },
            variantImagesChecked: { [targetHistoryId]: true },
        });
        expect(moved).not.toHaveProperty('parentId');
        await expect(productCollection().findOne(await productKey(source))).resolves.toBeNull();
    });

    it('persists a removal marker only for the selected stock year', async () => {
        await setProductRemovingAction({ ...stock, removing: true });
        const saved = await readProduct(source);

        expect(saved?.years).toStrictEqual([
            { year: currentYear - 1, amounts: [{ variant: jar, amount: 2 }] },
            { year: currentYear, amounts: [{ variant: jar, amount: 3 }], removing: true },
        ]);
    });

    it('splits consumption totals and history at midnight UTC on September 1', async () => {
        const boundaryYear = currentYear - 1;
        const periods = [
            {
                year: boundaryYear - 1,
                time: Date.UTC(2000 + boundaryYear, 7, 31, 23, 59, 59, 999),
                comment: 'Before the boundary',
                amount: 2,
            },
            { year: boundaryYear, time: Date.UTC(2000 + boundaryYear, 8, 1), comment: 'At the boundary', amount: 5 },
        ];
        const jarId = await variantId(source.group, jar);
        await productCollection().updateOne(await productKey(source), {
            $set: {
                updates: periods.map(({ time, comment, amount }) => ({
                    time,
                    comment,
                    years: [
                        { year: currentYear - 1, amounts: [{ variantId: jarId, amount: -amount, recycled: false }] },
                    ],
                })),
                years: [{ year: currentYear, amounts: [{ variantId: jarId, amount: 3 }] }],
            },
        });

        await expect(readProductConsumptionYears(source)).resolves.toStrictEqual([boundaryYear, boundaryYear - 1]);

        for (const { year, comment, amount } of periods) {
            const identity = { ...source, year };

            await expect(readProductSummary(identity)).resolves.toStrictEqual([
                { variant: jar, amount, recycled: false },
            ]);
            expect((await getSummaryHistory(identity)).updates.map((entry) => entry.comment)).toStrictEqual([comment]);
        }
    });

    function uploadArchive(bytes: Uint8Array) {
        const data = new FormData();
        data.set('import', new File([Uint8Array.from(bytes)], 'catalog.zip', { type: 'application/zip' }));
        return importArchive(data);
    }

    async function importCatalog(documents: unknown, images: Record<string, string> = {}) {
        const zip = new JSZip().file('data.json', JSON.stringify(documents));
        for (const [relativePath, content] of Object.entries(images)) {
            zip.file(`images/${relativePath}`, content);
        }
        return uploadArchive(await zip.generateAsync({ type: 'uint8array' }));
    }

    it('restores an export over existing data and preserves sessions, profiles, and catalog indexes', async () => {
        const indexes = await Promise.all(
            ['products', 'variants', 'groups'].map((name) => database.collection(name).indexes())
        );
        const profile = { email: 'archive-preserved@example.test' };
        const activeSession = { tokenHash: 'archive-preserved', expiresAt: new Date(Date.now() + 60_000) };
        await database.collection('user_profiles').insertOne(profile);
        await database.collection('sessions').insertOne(activeSession);
        try {
            await productCollection().updateOne(await productKey(source), {
                $set: {
                    expiryToleranceDays: 14,
                    years: [
                        {
                            year: currentYear,
                            amounts: [{ variantId: await variantId(source.group, jar), amount: 2.5 }],
                        },
                    ],
                },
            });
            const exported = Buffer.from(await exportArchive(), 'base64');
            await productCollection().insertOne(await productKey({ group: source.group, name: 'Added after export' }));

            await expect(uploadArchive(exported)).resolves.toBeUndefined();
            expect((await getProductsAction()).products).toContainEqual(
                expect.objectContaining({
                    ...source,
                    expiryToleranceDays: 14,
                    years: [
                        {
                            year: currentYear,
                            amounts: [
                                {
                                    variant: jar,
                                    variantId: await variantId(source.group, jar),
                                    amount: 2.5,
                                },
                            ],
                        },
                    ],
                })
            );
            await expect(productCollection().countDocuments({ name: 'Added after export' })).resolves.toBe(0);
            await expect(
                database.collection('sessions').findOne({ tokenHash: activeSession.tokenHash })
            ).resolves.toStrictEqual(expect.objectContaining(activeSession));
            await expect(database.collection('user_profiles').findOne({ email: profile.email })).resolves.toStrictEqual(
                expect.objectContaining(profile)
            );
            await expect(
                Promise.all(['products', 'variants', 'groups'].map((name) => database.collection(name).indexes()))
            ).resolves.toStrictEqual(indexes);
        } finally {
            await database.collection('sessions').deleteOne({ tokenHash: activeSession.tokenHash });
            await database.collection('user_profiles').deleteOne({ email: profile.email });
        }
    });

    it('keeps the original product identity when a rename reuses its previous name', async () => {
        const collection = productCollection();
        const original = (await collection.findOne(await productKey(source)))!;
        const productId = String(original._id);
        const identifiedSource = { ...source, productId, groupId: original.groupId };
        const expected = {
            parent: '',
            parentId: original.parentId ?? null,
            expiryToleranceDays: original.expiryToleranceDays ?? 0,
            image: original.image ?? '',
        };
        const target = {
            ...source,
            groupId: original.groupId,
            parent: '',
            parentId: expected.parentId,
            expiryToleranceDays: 33,
        };
        await collection.updateOne({ _id: original._id }, { $set: { name: 'Miško avietės' } });
        const { insertedId: replacementId } = await collection.insertOne({
            groupId: original.groupId,
            name: source.name,
            ...(original.parentId && { parentId: original.parentId }),
            ...(original.image && { image: original.image }),
            ...(original.expiryToleranceDays && { expiryToleranceDays: original.expiryToleranceDays }),
        });

        await expect(editProductAction({ source: identifiedSource, expected, target })).resolves.toStrictEqual({
            conflict: true,
        });
        await expect(collection.findOne({ _id: replacementId })).resolves.toMatchObject({ name: source.name });
        expect((await collection.findOne({ _id: replacementId }))?.expiryToleranceDays).toBe(
            original.expiryToleranceDays
        );

        await expect(
            editProductAction({
                source: { ...identifiedSource, name: 'Miško avietės' },
                expected,
                target: { ...target, name: 'Miško avietės' },
            })
        ).resolves.toBeUndefined();
        await expect(collection.findOne({ _id: original._id })).resolves.toMatchObject({ expiryToleranceDays: 33 });
    });

    it('creates a product under the chosen category and parent even after their labels change', async () => {
        const collection = productCollection();
        const parent = (await collection.findOne(await productKey(source)))!;
        await renameGroupAction({ group: source.group, targetGroup: 'Miško uogos' });
        await collection.updateOne({ _id: parent._id }, { $set: { name: 'Miško avietės' } });

        const id = await addProductAction({
            group: source.group,
            groupId: parent.groupId,
            name: 'Dovana',
            parent: source.name,
            parentId: String(parent._id),
        });

        expect((await getProductsAction()).products).toContainEqual(
            expect.objectContaining({
                id,
                group: 'Miško uogos',
                groupId: parent.groupId,
                parent: 'Miško avietės',
                parentId: String(parent._id),
                name: 'Dovana',
            })
        );
    });

    it('applies a review to the original product after a rename', async () => {
        const collection = productCollection();
        const original = (await collection.findOne(await productKey(source)))!;
        await collection.updateOne({ _id: original._id }, { $set: { name: 'Miško avietės', missing: true } });
        const { insertedId: replacementId } = await collection.insertOne({
            groupId: original.groupId,
            name: source.name,
            missing: true,
        });

        await expect(
            applyReviewAction({ updates: [{ productId: String(original._id), missing: false }] })
        ).resolves.toBeUndefined();

        expect((await collection.findOne({ _id: original._id }))?.missing).toBeUndefined();
        await expect(collection.findOne({ _id: replacementId })).resolves.toMatchObject({ missing: true });
    });

    it('can replace the catalog with empty collections', async () => {
        await expect(importCatalog({ products: [], variants: [], groups: [] })).resolves.toBeUndefined();

        await expect(catalog()).resolves.toStrictEqual([[], [], []]);
    });

    it('keeps concurrent imports separate even when starting from an empty catalog', async () => {
        await importEverything({ products: [], variants: [], groups: [] }, async () => {});
        const firstReady = Promise.withResolvers<void>();
        const releaseFirst = Promise.withResolvers<void>();
        const documents = (group: string) => ({
            products: [{ group, name: 'Product' }],
            variants: [{ group, variant: 'Variant', order: 0 }],
            groups: [{ group, order: 0 }],
        });
        const first = importEverything(documents('First'), async () => {
            firstReady.resolve();
            await releaseFirst.promise;
        });
        try {
            await Promise.race([firstReady.promise, first]);

            await expect(catalog()).resolves.toStrictEqual([[], [], []]);

            const second = importEverything(documents('Second'), async () => {});
            releaseFirst.resolve();
            await Promise.all([first, second]);

            const secondId = await groupId('Second');

            await expect(catalog()).resolves.toStrictEqual([
                [expect.objectContaining({ group: 'Second', order: 0 })],
                [expect.objectContaining({ groupId: secondId, variant: 'Variant', order: 0 })],
                [expect.objectContaining({ groupId: secondId, name: 'Product' })],
            ]);
        } finally {
            releaseFirst.resolve();
            await first;
        }
    });

    it('retries product creation against the new category ID after a concurrent import', async () => {
        const draft = { group: source.group, name: 'Concurrent product' };
        const previousGroupId = await groupId(draft.group);
        const importHasLock = Promise.withResolvers<void>();
        const releaseImport = Promise.withResolvers<void>();
        const replacing = importEverything(
            { groups: [{ group: draft.group, order: 0 }], variants: [], products: [] },
            async () => {
                importHasLock.resolve();
                await releaseImport.promise;
            }
        );
        try {
            await Promise.race([importHasLock.promise, replacing]);

            await expect(addProductAction(draft)).rejects.toMatchObject({
                errorLabels: expect.arrayContaining(['TransientTransactionError']),
            });
            await expect(productCollection().findOne({ name: draft.name })).resolves.toBeNull();
        } finally {
            releaseImport.resolve();
            await replacing;
        }

        const replacementGroupId = await groupId(draft.group);

        expect(replacementGroupId).not.toBe(previousGroupId);

        await expect(addProductAction(draft)).resolves.toBeUndefined();
        await expect(productCollection().findOne({ name: draft.name })).resolves.toMatchObject({
            groupId: replacementGroupId,
        });
        await expect(productCollection().countDocuments({ groupId: previousGroupId })).resolves.toBe(0);
    });

    it('reads an imported legacy product with null history years and stock amounts', async () => {
        const time = '2026-09-01T00:00:00Z';

        await expect(
            importCatalog({
                groups: [{ group: source.group, order: 0 }],
                variants: [],
                products: [
                    {
                        ...source,
                        years: [{ year: currentYear, amounts: null }],
                        updates: [{ time, years: null }],
                        undates: [{ time, years: null }],
                    },
                ],
            })
        ).resolves.toBeUndefined();

        expect((await getProductsAction()).products).toStrictEqual([
            expect.objectContaining({
                ...source,
                years: [{ year: currentYear, amounts: [] }],
                updates: [{ time: Date.parse(time), years: [] }],
                undates: [{ time: Date.parse(time), years: [] }],
            }),
        ]);
    });

    it('rolls back earlier collection writes when the last collection violates a unique index', async () => {
        const groups = database.collection('groups');
        const index = await groups.createIndex({ order: 1 }, { name: 'integration_unique_order', unique: true });
        const before = await catalog();
        const image = 'ab/cd/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png';
        const filesBefore = await readdir(imageDirectory.path, { recursive: true });
        try {
            await expect(
                importCatalog(
                    {
                        products: [{ group: 'New', name: 'New product', image: `/images/${image}` }],
                        variants: [{ group: 'New', variant: 'New variant', order: 0 }],
                        groups: [
                            { group: 'New', order: 0 },
                            { group: 'Duplicate order', order: 0 },
                        ],
                    },
                    { [image]: 'not published' }
                )
            ).resolves.toBe(SchemaError.ImportFailed);

            await expect(catalog()).resolves.toStrictEqual(before);
            await expect(readdir(imageDirectory.path, { recursive: true })).resolves.toStrictEqual(filesBefore);
        } finally {
            await groups.dropIndex(index);
        }
    });

    it('restores a separate file for each reference to an archived image', async () => {
        const image = 'ab/cd/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png';
        const unreferenced = 'ab/cd/dddddddddddddddddddddddddddddddd.png';
        const archiveUrl = `/images/${image}`;
        const oldPath = path.join(imageDirectory.path, image);
        await mkdir(path.dirname(oldPath), { recursive: true });
        await writeFile(oldPath, 'existing image');
        const archived = {
            products: [
                {
                    ...source,
                    image: archiveUrl,
                    photo: archiveUrl,
                    variantImages: { [jar]: archiveUrl },
                    variantPhotos: { [jar]: archiveUrl },
                },
            ],
            groups: [{ group: source.group, order: 0, image: archiveUrl, photo: archiveUrl }],
            variants: [],
        };

        const filesBefore = (await readdir(imageDirectory.path, { recursive: true })).filter((file) =>
            file.endsWith('.png')
        );

        await expect(
            importCatalog(archived, { [image]: 'archive image', [unreferenced]: 'unused' })
        ).resolves.toBeUndefined();

        const restored = await productCollection().findOne(await productKey(source));
        const restoredGroup = await database.collection('groups').findOne({ group: source.group });
        const restoredVariant = await variantCollection().findOne(
            await variantKey({ group: source.group, variant: jar })
        );

        expect(restoredVariant).toMatchObject({ archivedAt: 0 });

        const restoredVariantId = restoredVariant!._id.toHexString();

        const urls = [
            restored?.image,
            restored?.photo,
            restored?.variantImages?.[restoredVariantId],
            restored?.variantPhotos?.[restoredVariantId],
            restoredGroup?.image,
            restoredGroup?.photo,
        ];

        const paths = urls.map((url) => path.join(imageDirectory.path, url!.slice('/images/'.length)));
        const filesAfter = (await readdir(imageDirectory.path, { recursive: true })).filter((file) =>
            file.endsWith('.png')
        );
        const readImages = (files: readonly string[]) =>
            Promise.all(
                files.map((file) => readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => error.code))
            );

        expect({
            urls,
            uniqueUrls: new Set([archiveUrl, ...urls]).size,
            fileCount: filesAfter.length,
            contents: await readImages([...paths, oldPath]),
        }).toStrictEqual({
            urls: Array.from({ length: 6 }, () =>
                expect.stringMatching(/^\/images\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{32}\.png$/)
            ),
            uniqueUrls: 7,
            fileCount: filesBefore.length + 6,
            contents: [...Array<string>(6).fill('archive image'), 'existing image'],
        });

        const [productImage] = paths;
        const productId = restored!._id.toHexString();
        const changes = database.collection(CATALOG_CHANGES_COLLECTION);
        await database.command({ collMod: changes.collectionName, validator: { blocked: { $exists: true } } });
        try {
            await expect(setProductImageAction({ ...source, productId, image: '' })).rejects.toMatchObject({
                code: 121,
            });
            await expect(readFile(productImage, 'utf8')).resolves.toBe('archive image');
            await expect(productCollection().findOne(await productKey(source))).resolves.toMatchObject({
                image: urls[0],
            });

            await expect(importCatalog(archived, { [image]: 'archive image' })).resolves.toBe(SchemaError.ImportFailed);
            await expect(
                readdir(imageDirectory.path, { recursive: true }).then((files) =>
                    files.filter((file) => file.endsWith('.png')).sort()
                )
            ).resolves.toStrictEqual(filesAfter.toSorted());
        } finally {
            await database.command({ collMod: changes.collectionName, validator: {} });
        }

        await setProductImageAction({ ...source, name: 'Previous name', productId, image: '' });

        await expect(readImages(paths)).resolves.toStrictEqual([
            'ENOENT',
            'ENOENT',
            'archive image',
            'archive image',
            'archive image',
            'archive image',
        ]);

        await setVariantImageAction({
            ...source,
            name: 'Previous name',
            productId,
            variant: 'Previous label',
            variantId: restoredVariantId,
            image: '',
        });

        await expect(readImages(paths)).resolves.toStrictEqual([
            'ENOENT',
            'ENOENT',
            'ENOENT',
            'ENOENT',
            'archive image',
            'archive image',
        ]);
    });

    it('keeps the catalog intact when image storage cannot be written', async () => {
        const before = await catalog();
        const root = imageDirectory.path;
        imageDirectory.path = path.join(root, 'blocked');
        await writeFile(imageDirectory.path, 'blocks image writes');
        const image = 'ab/cd/cccccccccccccccccccccccccccccccc.png';
        try {
            await expect(
                importCatalog(
                    { products: [{ ...source, image: `/images/${image}` }], groups: [], variants: [] },
                    { [image]: 'archive image' }
                )
            ).resolves.toBe(SchemaError.ImportFailed);

            await expect(catalog()).resolves.toStrictEqual(before);
        } finally {
            imageDirectory.path = root;
        }
    });

    it.each(['broken ZIP', 'invalid schema'])('rejects a %s without replacing any catalog data', async (kind) => {
        const before = await catalog();
        const zip = new JSZip().file('data.json', '{}');
        const bytes =
            kind === 'broken ZIP'
                ? new TextEncoder().encode('not a zip')
                : await zip.generateAsync({ type: 'uint8array' });
        const data = new FormData();
        data.set('import', new File([Uint8Array.from(bytes)], 'invalid.zip', { type: 'application/zip' }));

        await expect(importArchive(data)).resolves.toBe(SchemaError.ImportFailed);
        await expect(catalog()).resolves.toStrictEqual(before);
    });
});
