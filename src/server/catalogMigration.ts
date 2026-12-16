import { ObjectId, type Db, type Document } from 'mongodb';

import { CATALOG_SCHEMA_VERSION } from '~/common/catalog';

const SCHEMA_COLLECTION = 'schemaMigrations';
const SCHEMA_ID = 'catalog';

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

export async function assertCatalogSchema(database: Db): Promise<void> {
    const marker = await database
        .collection<SchemaVersion>(SCHEMA_COLLECTION)
        .findOne({ _id: SCHEMA_ID }, { readConcern: { level: 'majority' } });
    if (
        !marker ||
        (Number.isInteger(marker.version) && marker.version >= 0 && marker.version < CATALOG_SCHEMA_VERSION)
    ) {
        throw new Error('Catalog schema migration is pending');
    }
    if (marker.version !== CATALOG_SCHEMA_VERSION) {
        throw new Error('Unsupported catalog schema version');
    }
}
