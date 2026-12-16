import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { MongoClient, ObjectId, type Db } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

import { CATALOG_SCHEMA_VERSION } from '~/common/catalog';
import {
    assertCatalogSchema,
    catalogSchemaStatus,
    convertLegacyCatalog,
    migrateCatalog,
} from '~/server/catalogMigration';

describe('catalog schema migration', () => {
    let mongo: MongoMemoryReplSet | undefined;
    let client: MongoClient | undefined;
    let database: Db;
    let databaseNumber: number;

    beforeAll(async () => {
        databaseNumber = 0;
        mongo = await MongoMemoryReplSet.create({
            binary: { version: '8.2.6' },
            replSet: { count: 1, ip: '127.0.0.1', storageEngine: 'wiredTiger' },
        });
        client = await MongoClient.connect(mongo.getUri());
    }, 120_000);

    beforeEach(() => {
        database = client!.db(`rusys_vitest_catalog_migration_${++databaseNumber}`);
    });

    afterAll(async () => {
        try {
            await client?.close();
        } finally {
            await mongo?.stop();
        }
    });

    it('uses the database selected by the MongoDB URI when DB_NAME is unset', async () => {
        const run = promisify(execFile);
        const env = { ...process.env, DB: mongo!.getUri(database.databaseName) };
        delete env.DB_NAME;
        const invoke = async (command: string) =>
            run(process.execPath, ['--import', 'tsx', 'scripts/migrate-catalog.ts', command], { env });

        await expect(invoke('check')).resolves.toMatchObject({ stdout: 'pending\n' });

        await invoke('apply');

        await expect(invoke('check')).resolves.toMatchObject({ stdout: 'current\n' });
        await expect(catalogSchemaStatus(database)).resolves.toBe('current');
    });

    it('reuses IDs, rewrites every reference, and records the version for an idempotent retry', async () => {
        const groups = database.collection('groups');
        const products = database.collection('products');
        const variants = database.collection('variants');
        const { insertedIds: groupIds } = await groups.insertMany([
            { group: 'A', order: 0, _catalogRefRevision: 7 },
            { group: 'B', order: 1 },
        ]);
        await variants.createIndex({ group: 1, variant: 1 }, { name: 'group_variant', unique: true });
        await products.createIndex({ group: 1, name: 1 }, { name: 'group_name', unique: true });
        await products.createIndex({ name: 1 }, { name: 'name' });
        const { insertedIds: variantIds } = await variants.insertMany([
            { group: 'A', variant: 'Jar', order: 0, _catalogRefRevision: 5 },
            { group: 'B', variant: 'Jar', order: 0 },
        ]);
        const amounts = [{ variant: 'Jar', amount: 2, home: true }];
        const years = [{ year: 25, amounts }];
        const history = [{ time: 123, user: 'user', years }];
        const { insertedIds: productIds } = await products.insertMany([
            { group: 'A', name: 'Parent' },
            {
                group: 'A',
                name: 'Child',
                parent: 'Parent',
                years,
                updates: history,
                undates: history,
                variantImages: { Jar: 'thumbnail' },
                variantPhotos: { Jar: 'full image' },
                variantImagesChecked: { Jar: false },
            },
            { group: 'B', name: 'Child', years },
        ]);

        await migrateCatalog(database);
        await migrateCatalog(database);

        const jar = variantIds[0].toHexString();
        const migratedAmounts = [{ variantId: jar, amount: 2, home: true }];
        const migratedYears = [{ year: 25, amounts: migratedAmounts }];
        const migratedHistory = [{ time: 123, user: 'user', years: migratedYears }];

        await expect(groups.findOne({ _id: groupIds[0] })).resolves.toStrictEqual({
            _id: groupIds[0],
            group: 'A',
            order: 0,
        });
        await expect(variants.findOne({ _id: variantIds[0] })).resolves.toStrictEqual({
            _id: variantIds[0],
            groupId: groupIds[0].toHexString(),
            variant: 'Jar',
            order: 0,
        });
        await expect(products.findOne({ _id: productIds[1] })).resolves.toStrictEqual({
            _id: productIds[1],
            name: 'Child',
            groupId: groupIds[0].toHexString(),
            parentId: productIds[0].toHexString(),
            years: migratedYears,
            updates: migratedHistory,
            undates: migratedHistory,
            variantImages: { [jar]: 'thumbnail' },
            variantPhotos: { [jar]: 'full image' },
            variantImagesChecked: { [jar]: false },
        });
        await expect(products.findOne({ _id: productIds[2] })).resolves.toMatchObject({
            groupId: groupIds[1].toHexString(),
            years: [{ year: 25, amounts: [{ variantId: variantIds[1].toHexString(), amount: 2, home: true }] }],
        });
        await expect(products.indexes()).resolves.toStrictEqual(
            expect.arrayContaining([expect.objectContaining({ name: 'name' })])
        );
        await expect(products.indexExists('group_name')).resolves.toBe(false);
        await expect(variants.indexExists('group_variant')).resolves.toBe(false);
        await expect(assertCatalogSchema(database)).resolves.toBeUndefined();
        await expect(database.collection('schemaMigrations').findOne()).resolves.toStrictEqual({
            _id: 'catalog',
            version: CATALOG_SCHEMA_VERSION,
        });
    });

    it('rolls back documents and the version when a later collection rejects migration', async () => {
        const groups = database.collection('groups');
        const { insertedId } = await groups.insertOne({ group: 'A', order: 0, _catalogRefRevision: 2 });
        const variants = await database.createCollection('variants', { validator: { group: { $type: 'string' } } });
        await variants.createIndex({ group: 1, variant: 1 }, { name: 'group_variant', unique: true });
        await variants.insertOne({ group: 'A', variant: 'Jar', order: 0 });

        await expect(migrateCatalog(database)).rejects.toMatchObject({ code: 121 });

        await expect(groups.findOne({ _id: insertedId })).resolves.toMatchObject({ _catalogRefRevision: 2 });
        await expect(variants.findOne({ variant: 'Jar' })).resolves.toMatchObject({ group: 'A' });
        await expect(variants.indexExists('group_variant')).resolves.toBe(true);
        await expect(catalogSchemaStatus(database)).resolves.toBe('pending');
        await expect(database.collection('schemaMigrations').findOne()).resolves.toBeNull();
    });

    it('migrates a new empty database and rejects an unknown schema version', async () => {
        await expect(catalogSchemaStatus(database)).resolves.toBe('pending');
        await expect(assertCatalogSchema(database)).rejects.toThrow('Catalog schema migration is pending');
        await expect(database.collection('schemaMigrations').findOne()).resolves.toBeNull();

        await migrateCatalog(database);

        await expect(catalogSchemaStatus(database)).resolves.toBe('current');

        const versions = database.collection<{ _id: string; version: number }>('schemaMigrations');
        await versions.updateOne({ _id: 'catalog' }, { $set: { version: CATALOG_SCHEMA_VERSION + 1 } });

        await expect(migrateCatalog(database)).rejects.toThrow('Unsupported catalog schema version');
        await expect(assertCatalogSchema(database)).rejects.toThrow('Unsupported catalog schema version');
    });

    it('splits shared image references on a version-one catalog into independently removable files', async () => {
        const directory = await mkdtemp(path.join(tmpdir(), 'rusys-image-ownership-'));
        const sharedPath = 'ab/cd/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png';
        const sharedUrl = `/images/${sharedPath}`;
        const otherUrl = 'https://example.com/image.png';
        const groups = database.collection('groups');
        const products = database.collection('products');
        try {
            await mkdir(path.dirname(path.join(directory, sharedPath)), { recursive: true });
            await writeFile(path.join(directory, sharedPath), 'shared image bytes');
            await database.collection<{ _id: string; version: number }>('schemaMigrations').insertOne({
                _id: 'catalog',
                version: 1,
            });
            const { insertedId: groupId } = await groups.insertOne({ group: 'A', order: 0, image: sharedUrl });
            const { insertedId: productId } = await products.insertOne({
                groupId: groupId.toHexString(),
                name: 'Product',
                image: `${sharedUrl}?w=64`,
                photo: otherUrl,
                variantImages: { variantId: sharedUrl },
            });

            await migrateCatalog(database, directory);

            await expect(catalogSchemaStatus(database)).resolves.toBe('current');

            const group = await groups.findOne({ _id: groupId });
            const product = await products.findOne({ _id: productId });
            const urls = [group?.image, product?.image, product?.variantImages.variantId] as string[];

            expect(new Set(urls).size).toBe(3);
            expect(product?.photo).toBe(otherUrl);

            expect(product?.image).toMatch(/\?w=64$/);

            const paths = urls.map((url) => path.join(directory, url.slice('/images/'.length).split('?')[0]));
            const inodes = await Promise.all(paths.map(async (file) => (await stat(file)).ino));

            expect(new Set(inodes).size).toBe(3);

            await migrateCatalog(database, directory);

            await expect(products.findOne({ _id: productId })).resolves.toStrictEqual(product);

            await rm(paths[1]);

            await expect(readFile(paths[0], 'utf8')).resolves.toBe('shared image bytes');
            await expect(readFile(paths[2], 'utf8')).resolves.toBe('shared image bytes');
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('rechecks the version when another runner commits the same migration concurrently', async () => {
        const { insertedId } = await database.collection('groups').insertOne({ group: 'A', order: 0 });
        const products = database.collection('products');
        await products.insertOne({ group: 'A', name: 'Product' });

        await Promise.all([migrateCatalog(database), migrateCatalog(database)]);

        await expect(catalogSchemaStatus(database)).resolves.toBe('current');
        await expect(products.findOne()).resolves.toMatchObject({ groupId: insertedId.toHexString() });
        await expect(products.countDocuments()).resolves.toBe(1);
    });

    it('keeps missing legacy image sources independent without creating empty files', async () => {
        const directory = await mkdtemp(path.join(tmpdir(), 'rusys-missing-image-'));
        const missing = '/images/ab/cd/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png';
        const groups = database.collection('groups');
        const products = database.collection('products');
        try {
            const { insertedId: groupId } = await groups.insertOne({ group: 'A', order: 0, image: missing });
            const { insertedId: productId } = await products.insertOne({ group: 'A', name: 'B', image: missing });

            await migrateCatalog(database, directory);

            const group = await groups.findOne({ _id: groupId });
            const product = await products.findOne({ _id: productId });

            expect(group?.image).toBe(missing);
            expect(product?.image).not.toBe(missing);
            await expect(stat(path.join(directory, product?.image.slice('/images/'.length)))).rejects.toMatchObject({
                code: 'ENOENT',
            });
            await expect(catalogSchemaStatus(database)).resolves.toBe('current');
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });
});

describe('legacy catalog conversion', () => {
    it('keeps unresolved legacy references under their original names as archived records', () => {
        const { groups, variants, products } = convertLegacyCatalog({
            groups: [],
            variants: [],
            products: [
                {
                    group: 'Old',
                    name: 'A',
                    parent: 'Parent',
                    years: null,
                    updates: [{ time: 2, years: [{ year: 25, amounts: [{ variant: 'Removed', amount: 1 }] }] }],
                    variantImagesChecked: Object.fromEntries([['__proto__', true]]),
                },
                { group: 'Old', name: 'B', parent: '', updates: [{ time: 1, years: null }], undates: null },
            ],
        });
        const groupId = groups[0]._id.toHexString();
        const removedVariant = variants.find(({ variant }) => variant === 'Removed');
        const imageVariant = variants.find(({ variant }) => variant === '__proto__');
        const parent = products.find(({ name }) => name === 'Parent');

        expect(groups).toStrictEqual([{ _id: groups[0]._id, group: 'Old', order: 0, archivedAt: 0 }]);
        expect(removedVariant).toMatchObject({ groupId, archivedAt: 0 });
        expect(imageVariant).toMatchObject({ groupId, archivedAt: 0 });
        expect(parent).toMatchObject({ groupId, archivedAt: 0 });
        expect(products[0]).toMatchObject({
            groupId,
            parentId: parent!._id.toHexString(),
            years: null,
            updates: [
                {
                    time: 2,
                    years: [{ year: 25, amounts: [{ variantId: removedVariant!._id.toHexString(), amount: 1 }] }],
                },
            ],
            variantImagesChecked: { [imageVariant!._id.toHexString()]: true },
        });
        expect(products[1]).toMatchObject({ updates: [{ time: 1, years: [] }], undates: null });
        expect(products[1]).not.toHaveProperty('parentId');
    });

    it('refuses ambiguous or malformed legacy records', () => {
        const group = { _id: new ObjectId(), group: 'A', order: 0 };

        expect(() =>
            convertLegacyCatalog({ groups: [group, { ...group, _id: new ObjectId() }], products: [], variants: [] })
        ).toThrow('Duplicate legacy catalog identity');
        expect(() =>
            convertLegacyCatalog({
                groups: [{ ...group, _id: 'A' }],
                variants: [],
                products: [],
            })
        ).toThrow('Unsupported catalog document identifier');
        expect(() =>
            convertLegacyCatalog({
                groups: [group],
                variants: [],
                products: [{ group: 'A', name: 'Product', years: [{}], undates: 'Old' }],
            })
        ).toThrow('Invalid legacy catalog list');

        expect(() =>
            convertLegacyCatalog({
                groups: [group],
                variants: [],
                products: [{ group: 'A', name: 'Product', years: [null] }],
            })
        ).toThrow('Invalid legacy catalog record');
        expect(() =>
            convertLegacyCatalog({
                groups: [group],
                variants: [],
                products: [{ group: 'A', name: 'Product', variantImages: new Date(0) }],
            })
        ).toThrow('Invalid legacy catalog record');
        expect(() => convertLegacyCatalog({ groups: [{ group: null, order: 0 }], variants: [], products: [] })).toThrow(
            'Invalid legacy catalog name'
        );
    });

    it('preserves metadata in history entries without amount lists', () => {
        const { products, variants } = convertLegacyCatalog({
            groups: [{ group: 'A', order: 0 }],
            variants: [],
            products: [
                {
                    group: 'A',
                    name: 'Product',
                    years: [{ year: 25, removing: true }],
                    updates: [{ time: 1, comment: 'Legacy audit entry' }],
                    undates: [{ time: 2, years: [{ year: 24, amounts: null }] }],
                },
            ],
        });

        expect(products[0]).toMatchObject({
            years: [{ year: 25, removing: true, amounts: [] }],
            updates: [{ time: 1, comment: 'Legacy audit entry', years: [] }],
            undates: [{ time: 2, years: [{ year: 24, amounts: [] }] }],
        });
        expect(variants).toStrictEqual([]);
    });
});
