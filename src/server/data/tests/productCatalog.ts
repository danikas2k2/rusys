import { getGroupsFixture, getProductsFixture, getVariantsFixture } from '@tests/fixtures';

import { ObjectId, type Db, type Document } from 'mongodb';

import type { Group, Product, Update, Variant, VariantAmount, YearAmounts } from '~/schema';
import type { StoredAmount, StoredProduct, StoredYear } from '~/server/data/productStorage';
import type { StoredVariant } from '~/server/data/variants';

function mapYears<T extends YearAmounts | StoredYear, A extends VariantAmount | StoredAmount>(
    years: readonly T[] | undefined,
    convert: (amount: T['amounts'][number]) => A
): (Omit<T, 'amounts'> & { amounts: A[] })[] | undefined {
    return years?.map(({ amounts, ...year }) => ({ ...year, amounts: amounts.map(convert) }));
}

/** Bridges readable name-based test fixtures to stored references. Application reads and writes never use this helper. */
export function productCatalogFixture(database: Db) {
    const groups = database.collection<Group>('groups');
    const variants = database.collection<StoredVariant>('variants');
    const products = database.collection<StoredProduct>('products');

    async function lookupGroupId(group: string) {
        const found = await groups.findOne({ group });
        if (!found) {
            throw new Error(`Fixture category does not exist: ${group}`);
        }
        return found._id.toString();
    }

    async function references(groupId: string, values: readonly Partial<Product>[]) {
        const known = await variants.find({ groupId }).toArray();
        const ids = new Map(known.map(({ _id, variant }) => [variant, _id.toString()]));
        const requested = new Set<string>();
        for (const { years, updates, undates, variantImages, variantPhotos } of values) {
            for (const { amounts } of [
                ...(years ?? []),
                ...(updates ?? []).flatMap((record) => record.years),
                ...(undates ?? []).flatMap((record) => record.years),
            ]) {
                for (const { variant } of amounts ?? []) {
                    requested.add(variant);
                }
            }
            for (const variant of [...Object.keys(variantImages ?? {}), ...Object.keys(variantPhotos ?? {})]) {
                requested.add(variant);
            }
        }
        for (const variant of requested) {
            if (!ids.has(variant)) {
                const { insertedId } = await variants.insertOne({ groupId, variant, order: ids.size });
                ids.set(variant, insertedId.toString());
            }
        }
        return ids;
    }

    function toStorage(
        {
            group: _group,
            parent: _parent,
            years,
            updates,
            undates,
            variantImages,
            variantPhotos,
            ...rest
        }: Partial<Product>,
        ids: Map<string, string>
    ) {
        const amount = ({ variant, ...value }: VariantAmount): StoredAmount => ({
            ...value,
            variantId: ids.get(variant)!,
        });
        const history = (entries: readonly Update[]) =>
            entries.map(({ years: values, ...entry }) => ({ ...entry, years: mapYears(values, amount)! }));
        const images = (values: Readonly<Record<string, string>>) =>
            Object.fromEntries(Object.entries(values).map(([name, value]) => [ids.get(name)!, value]));
        return {
            ...rest,
            ...(years !== undefined ? { years: mapYears(years, amount)! } : {}),
            ...(updates !== undefined ? { updates: history(updates) } : {}),
            ...(undates !== undefined ? { undates: history(undates) } : {}),
            ...(variantImages !== undefined ? { variantImages: images(variantImages) } : {}),
            ...(variantPhotos !== undefined ? { variantPhotos: images(variantPhotos) } : {}),
        };
    }

    async function insertMany(rows: Product[], _options?: Document) {
        const found = await products.find().toArray();
        const productIds = new Map(found.map(({ _id, groupId, name }) => [JSON.stringify([groupId, name]), _id]));
        const pending = new Map<Product, { id: ObjectId; groupId: string }>();
        for (const row of rows) {
            const groupId = await lookupGroupId(row.group);
            const id = new ObjectId();
            productIds.set(JSON.stringify([groupId, row.name]), id);
            pending.set(row, { id, groupId });
        }
        const converted = [];
        for (const [row, { groupId, id }] of pending) {
            const parentId = row.parent ? productIds.get(JSON.stringify([groupId, row.parent]))?.toString() : undefined;
            const ids = await references(groupId, [row]);
            converted.push({
                ...toStorage(row, ids),
                _id: id,
                groupId,
                name: row.name,
                ...(parentId ? { parentId } : {}),
            });
        }
        return products.insertMany(converted);
    }

    async function readAll() {
        const categoryNames = new Map((await groups.find().toArray()).map(({ _id, group }) => [_id.toString(), group]));
        const variantNames = new Map(
            (await variants.find().toArray()).map(({ _id, variant }) => [_id.toString(), variant])
        );
        const rows = await products.find().toArray();
        const productNames = new Map(rows.map(({ _id, name }) => [_id.toString(), name]));
        const amount = ({ variantId, ...value }: StoredAmount): VariantAmount => ({
            ...value,
            variant: variantNames.get(variantId)!,
        });
        const history = (entries: readonly { time: number; years: readonly StoredYear[] }[]) =>
            entries.map(({ years, ...entry }) => ({ ...entry, years: mapYears(years, amount)! }));
        const images = (values: Readonly<Record<string, string>>) =>
            Object.fromEntries(Object.entries(values).map(([id, value]) => [variantNames.get(id)!, value]));
        return rows.map(
            ({ _id, groupId, parentId, years, updates, undates, variantImages, variantPhotos, ...rest }) => ({
                ...rest,
                group: categoryNames.get(groupId)!,
                ...(parentId ? { parent: productNames.get(parentId) } : {}),
                ...(years !== undefined ? { years: mapYears(years, amount)! } : {}),
                ...(updates !== undefined ? { updates: history(updates) } : {}),
                ...(undates !== undefined ? { undates: history(undates) } : {}),
                ...(variantImages !== undefined ? { variantImages: images(variantImages) } : {}),
                ...(variantPhotos !== undefined ? { variantPhotos: images(variantPhotos) } : {}),
            })
        );
    }

    return {
        insertMany,
        insertOne: (row: Product, options?: Document) => insertMany([row], options),
        async updateOne({ group, name }: Pick<Product, 'group' | 'name'>, { $set, $push, $unset, ...patch }: Document) {
            const groupId = await lookupGroupId(group);
            const push = $push?.updates as Update | undefined;
            const ids = await references(groupId, [$set ?? {}, ...(push ? [{ updates: [push] }] : [])]);
            const parent = $set?.parent
                ? await products.findOne({ groupId, name: $set.parent }, { projection: { _id: 1 } })
                : undefined;
            const { parent: unsetParent, ...restUnset } = $unset ?? {};
            return products.updateOne(
                { groupId, name },
                {
                    ...patch,
                    ...($set
                        ? { $set: { ...toStorage($set, ids), ...(parent ? { parentId: parent._id.toString() } : {}) } }
                        : {}),
                    ...(push ? { $push: { updates: toStorage({ updates: [push] }, ids).updates![0] } } : {}),
                    ...($unset ? { $unset: { ...restUnset, ...(unsetParent ? { parentId: '' } : {}) } } : {}),
                }
            );
        },
        async deleteMany(filter: Partial<Pick<Product, 'group' | 'name'>>) {
            const { group, ...identity } = filter;
            return products.deleteMany(group ? { ...identity, groupId: await lookupGroupId(group) } : identity);
        },
        readAll,
    };
}

export async function seedProductCatalog(database: Db, additionalGroups: readonly Group[] = []) {
    const fixtures = [...getGroupsFixture(), ...additionalGroups];
    const { insertedIds } = await database.collection('groups').insertMany(fixtures);
    const ids = new Map(fixtures.map(({ group }, index) => [group, insertedIds[index].toString()]));
    const groupId = (group: string) => {
        const id = ids.get(group);
        if (!id) {
            throw new Error('Missing fixture category');
        }
        return id;
    };
    await database
        .collection<StoredVariant>('variants')
        .insertMany(getVariantsFixture().map(({ group, ...variant }) => ({ ...variant, groupId: groupId(group) })));
    await productCatalogFixture(database).insertMany(getProductsFixture());
    return groupId;
}

export async function readVariantFixture(database: Db): Promise<Variant[]> {
    const groups = await database.collection<Group>('groups').find().toArray();
    const byId = new Map(groups.map(({ _id, group }) => [_id.toString(), group]));
    const stored = await database
        .collection<StoredVariant>('variants')
        .find<StoredVariant>({}, { projection: { _id: 0 } })
        .toArray();
    return stored.map(({ groupId, ...variant }) => ({ ...variant, group: byId.get(groupId)! }));
}
