import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
    MongoError,
    MongoServerError,
    ObjectId,
    type AnyBulkWriteOperation,
    type ClientSession,
    type Db,
    type Document,
    type IndexDescription,
} from 'mongodb';

import { CATALOG_SCHEMA_VERSION } from '~/common/catalog';
import { rewriteImageReferences } from '~/server/data/catalogImageReferences';
import {
    imageExtension,
    IMAGES_DIR,
    IMAGES_URL_PATH,
    imageUrlSuffix,
    resolveImagePath,
    shardedPath,
} from '~/server/data/imagePaths';

const SCHEMA_COLLECTION = 'schemaMigrations';
const SCHEMA_ID = 'catalog';
const majority = { w: 'majority' } as const;

type CatalogGroup = Document & { _id: ObjectId; group: string };
type CatalogVariant = Document & { _id: ObjectId; groupId: string; variant: string };
type CatalogProduct = Document & { _id: ObjectId; groupId: string; name: string };

export interface LegacyCatalogSnapshot {
    groups: readonly Document[];
    variants: readonly Document[];
    products: readonly Document[];
}

export interface MigratedCatalog {
    groups: CatalogGroup[];
    variants: CatalogVariant[];
    products: CatalogProduct[];
}

interface SchemaVersion {
    _id: string;
    version: number;
}

function documentId(value: unknown): ObjectId {
    if (value === undefined) {
        return new ObjectId();
    }
    if (!(value instanceof ObjectId)) {
        throw new Error('Unsupported catalog document identifier');
    }
    return value;
}

function name(value: unknown): string {
    if (typeof value !== 'string') {
        throw new Error('Invalid legacy catalog name');
    }
    return value;
}

function record(value: unknown): Document {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Invalid legacy catalog record');
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
        throw new Error('Invalid legacy catalog record');
    }
    return value;
}

function mapList(value: unknown, map: (entry: Document) => Document): Document[] | null | undefined {
    if (value == null) {
        return value;
    }
    if (!Array.isArray(value)) {
        throw new Error('Invalid legacy catalog list');
    }
    return value.map((entry: unknown) => map(record(entry)));
}

function indexUnique<T>(map: Map<string, T>, key: string, value: T): void {
    if (map.has(key)) {
        throw new Error('Duplicate legacy catalog identity');
    }
    map.set(key, value);
}

const scopedName = (groupId: string, localName: string) => JSON.stringify([groupId, localName]);

/** Reuse stored IDs when provided. Legacy archives receive IDs before resolving references. */
export function convertLegacyCatalog(snapshot: LegacyCatalogSnapshot): MigratedCatalog {
    const groups = new Map<string, CatalogGroup>();
    for (const { _id, group, _catalogRefRevision: _revision, ...fields } of snapshot.groups) {
        const label = name(group);
        indexUnique(groups, label, { ...fields, _id: documentId(_id), group: label });
    }

    // Older archives can omit referenced documents. An archived placeholder retains the exact
    // names and historical amounts/images without adding a choice to any active catalog list.
    function groupReference(group: unknown): string {
        const label = name(group);
        let target = groups.get(label);
        if (!target) {
            target = { _id: new ObjectId(), group: label, order: 0, archivedAt: 0 };
            groups.set(label, target);
        }
        return target._id.toHexString();
    }

    const variants = new Map<string, CatalogVariant>();
    for (const { _id, group, variant, _catalogRefRevision: _revision, ...fields } of snapshot.variants) {
        const groupId = groupReference(group);
        const label = name(variant);
        indexUnique(variants, scopedName(groupId, label), {
            ...fields,
            _id: documentId(_id),
            groupId,
            variant: label,
        });
    }

    function variantReference(groupId: string, variant: unknown): string {
        const label = name(variant);
        const key = scopedName(groupId, label);
        let target = variants.get(key);
        if (!target) {
            target = { _id: new ObjectId(), groupId, variant: label, order: 0, archivedAt: 0 };
            variants.set(key, target);
        }
        return target._id.toHexString();
    }

    const products = new Map<string, CatalogProduct>();
    const originalProducts = snapshot.products.map(({ _id, group, name: label, ...fields }): CatalogProduct => {
        const groupId = groupReference(group);
        const product = { ...fields, _id: documentId(_id), groupId, name: name(label) };
        indexUnique(products, scopedName(groupId, product.name), product);
        return product;
    });

    function parentReference(groupId: string, parent: unknown): string {
        const label = name(parent);
        const key = scopedName(groupId, label);
        let target = products.get(key);
        if (!target) {
            target = { _id: new ObjectId(), groupId, name: label, archivedAt: 0 };
            products.set(key, target);
        }
        return target._id.toHexString();
    }

    for (const product of originalProducts) {
        const {
            groupId,
            parent,
            years,
            updates,
            undates,
            variantImages,
            variantPhotos,
            variantImagesChecked,
            ...fields
        } = product;
        const convertYear = ({ amounts, ...year }: Document) => ({
            ...year,
            amounts:
                mapList(amounts, ({ variant, ...amount }) => ({
                    ...amount,
                    variantId: variantReference(groupId, variant),
                })) ?? [],
        });
        const convertHistory = ({ years: historyYears, ...entry }: Document) => ({
            ...entry,
            years: mapList(historyYears, convertYear) ?? [],
        });
        const convertImageMap = (value: unknown) =>
            Object.fromEntries(
                Object.entries(record(value)).map(([variant, metadata]) => [
                    variantReference(groupId, variant),
                    metadata,
                ])
            );
        products.set(scopedName(groupId, fields.name), {
            ...fields,
            groupId,
            ...(parent != null && parent !== '' ? { parentId: parentReference(groupId, parent) } : {}),
            ...(years !== undefined ? { years: mapList(years, convertYear) } : {}),
            ...(updates !== undefined ? { updates: mapList(updates, convertHistory) } : {}),
            ...(undates !== undefined ? { undates: mapList(undates, convertHistory) } : {}),
            ...(variantImages !== undefined ? { variantImages: convertImageMap(variantImages) } : {}),
            ...(variantPhotos !== undefined ? { variantPhotos: convertImageMap(variantPhotos) } : {}),
            ...(variantImagesChecked !== undefined
                ? { variantImagesChecked: convertImageMap(variantImagesChecked) }
                : {}),
        });
    }

    return { groups: [...groups.values()], variants: [...variants.values()], products: [...products.values()] };
}

const legacyIndexes = {
    products: [
        'group',
        'group_name',
        'group_name_year',
        'group_name_year_variant',
        'group_name_time_year',
        'group_name_time_year_variant',
    ],
    variants: ['group', 'group_variant'],
} as const;

async function migrateCatalogReferences(database: Db, session: ClientSession): Promise<void> {
    const snapshot = {
        groups: await database.collection('groups').find({}, { session }).toArray(),
        variants: await database.collection('variants').find({}, { session }).toArray(),
        products: await database.collection('products').find({}, { session }).toArray(),
    };
    const migrated = convertLegacyCatalog(snapshot);

    for (const collectionName of ['groups', 'variants', 'products'] as const) {
        const existing = new Set(snapshot[collectionName].map(({ _id }) => _id.toHexString()));
        const operations: AnyBulkWriteOperation<Document>[] = migrated[collectionName].map((document) =>
            existing.has(document._id.toHexString())
                ? { replaceOne: { filter: { _id: document._id }, replacement: document } }
                : { insertOne: { document } }
        );
        if (operations.length) {
            await database.collection(collectionName).bulkWrite(operations, { session });
        }
    }
    await database
        .collection<{ _id: string; revision: number }>('catalog_imports')
        .updateOne({ _id: 'catalog' }, { $setOnInsert: { revision: 0 } }, { upsert: true, session });
}

// A retry can reuse a completely copied file after a transaction abort or process interruption.
async function copyCatalogImage(source: string, destination: string): Promise<void> {
    const directory = path.dirname(destination);
    await fs.mkdir(directory, { recursive: true });
    const temporary = path.join(directory, `.${randomUUID()}.tmp`);
    try {
        const copied = await fs.copyFile(source, temporary, constants.COPYFILE_FICLONE).then(
            () => true,
            (error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT' || error.code === 'EISDIR') {
                    return false;
                }
                throw error;
            }
        );
        if (copied) {
            await fs.link(temporary, destination).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== 'EEXIST') {
                    throw error;
                }
            });
        }
    } finally {
        await fs.rm(temporary, { force: true });
    }
}

async function migrateImageOwnership(database: Db, session: ClientSession, imagesDirectory: string): Promise<void> {
    const seen = new Set<string>();
    const projection = { image: 1, photo: 1, variantImages: 1, variantPhotos: 1 };
    for (const collectionName of ['groups', 'products'] as const) {
        const collection = database.collection(collectionName);
        const records = collection.find({}, { projection, sort: { _id: 1 }, session });
        for await (const document of records) {
            const { _id, ...images } = document;
            const replacement = await rewriteImageReferences(images, async (url, field) => {
                const source = resolveImagePath(url, imagesDirectory);
                if (!source) {
                    return url;
                }
                if (!seen.has(source)) {
                    seen.add(source);
                    return url;
                }
                const relativeSource = path.relative(imagesDirectory, source);
                const owner = JSON.stringify([database.databaseName, collectionName, _id, field, relativeSource]);
                const uid = createHash('sha256').update(owner).digest('hex').slice(0, 32);
                const relativePath = shardedPath(uid, imageExtension(source));
                await copyCatalogImage(source, path.join(imagesDirectory, relativePath));
                return `${IMAGES_URL_PATH}/${relativePath}${imageUrlSuffix(url)}`;
            });
            if (replacement !== images) {
                await collection.updateOne({ _id }, { $set: replacement }, { session });
            }
        }
    }
}

const catalogMigrations = [
    { version: 1, obsoleteIndexes: legacyIndexes, apply: migrateCatalogReferences },
    { version: 2, obsoleteIndexes: {}, apply: migrateImageOwnership },
] as const;

async function readSchemaVersion(database: Db, session?: ClientSession): Promise<number> {
    const marker = await database
        .collection<SchemaVersion>(SCHEMA_COLLECTION)
        .findOne({ _id: SCHEMA_ID }, session ? { session } : { readConcern: { level: 'majority' } });
    if (!marker) {
        return 0;
    }
    if (!Number.isInteger(marker.version) || marker.version < 0 || marker.version > CATALOG_SCHEMA_VERSION) {
        throw new Error('Unsupported catalog schema version');
    }
    return marker.version;
}

function pendingMigrations(version: number) {
    const steps = catalogMigrations.filter((migration) => migration.version > version);
    if (
        steps.length !== CATALOG_SCHEMA_VERSION - version ||
        steps.some((step, index) => step.version !== version + index + 1)
    ) {
        throw new Error('Missing catalog schema migration');
    }
    return steps;
}

export async function catalogSchemaStatus(database: Db): Promise<'pending' | 'current'> {
    return pendingMigrations(await readSchemaVersion(database)).length ? 'pending' : 'current';
}

export async function assertCatalogSchema(database: Db): Promise<void> {
    if ((await catalogSchemaStatus(database)) !== 'current') {
        throw new Error('Catalog schema migration is pending');
    }
}

async function removeObsoleteIndexes(
    database: Db,
    collectionName: string,
    names: readonly string[],
    removed: Map<string, IndexDescription[]>
): Promise<void> {
    const collection = database.collection(collectionName);
    const indexes = await collection.indexes().catch((error: unknown) => {
        if (error instanceof MongoServerError && error.code === 26) {
            return [];
        }
        throw error;
    });
    for (const index of indexes) {
        if (!index.name || !names.includes(index.name) || index.key.group !== 1) {
            continue;
        }
        const dropped = await collection
            .dropIndex(index.name, { writeConcern: majority })
            .then(() => true)
            .catch((error: unknown) => {
                if (error instanceof MongoServerError && (error.code === 26 || error.code === 27)) {
                    return false;
                }
                throw error;
            });
        if (!dropped) {
            continue;
        }
        const { v, ...spec } = index;
        const saved = removed.get(collectionName) ?? [];
        saved.push({ ...spec, version: v });
        removed.set(collectionName, saved);
    }
}

/** Run behind the deployment maintenance lock, after the previous application has stopped. */
export async function migrateCatalog(database: Db, imagesDirectory = IMAGES_DIR): Promise<void> {
    const version = await readSchemaVersion(database);
    const steps = pendingMigrations(version);
    if (!steps.length) {
        return;
    }

    const versions = database.collection<SchemaVersion>(SCHEMA_COLLECTION);
    const removed = new Map<string, IndexDescription[]>();
    try {
        // MongoDB index DDL is outside the data transaction. The old unique name
        // indexes would treat every missing group as the same value.
        for (const step of steps) {
            for (const [collectionName, names] of Object.entries(step.obsoleteIndexes)) {
                await removeObsoleteIndexes(database, collectionName, names, removed);
            }
        }

        await database.client.withSession((session) =>
            session.withTransaction(
                async () => {
                    const current = await readSchemaVersion(database, session);
                    for (const step of pendingMigrations(current)) {
                        // Transactions contend on the marker from their first write. The
                        // new version becomes visible only after the catalog commit.
                        await versions.updateOne(
                            { _id: SCHEMA_ID },
                            { $set: { version: step.version } },
                            { session, upsert: true }
                        );
                        await step.apply(database, session, imagesDirectory);
                    }
                },
                { readConcern: { level: 'snapshot' }, writeConcern: majority }
            )
        );
    } catch (error) {
        // An unknown commit outcome must leave the indexes compatible with either result.
        // Otherwise restore the legacy indexes before surfacing a failed migration.
        if (!(error instanceof MongoError && error.hasErrorLabel('UnknownTransactionCommitResult'))) {
            const unchanged = (await readSchemaVersion(database)) === version;
            if (unchanged) {
                for (const [collectionName, indexes] of removed) {
                    await database.collection(collectionName).createIndexes(indexes);
                }
            }
        }
        throw error;
    }
}
