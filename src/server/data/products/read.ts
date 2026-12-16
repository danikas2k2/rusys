import type { ClientSession, Filter } from 'mongodb';

import type { Product, Summary } from '~/schema';
import { productDisplayStages, productFilter, storedProducts, type StoredProduct } from '~/server/data/productStorage';
import { summarizeCatalogProduct } from '~/server/data/summary';
import { getYears } from '~/server/data/years';
import { db } from '~/server/db';
import { withSpan } from '~/server/tracing';

export async function getProducts(years: readonly number[], session: ClientSession): Promise<Product[]> {
    return withSpan('products.read', async () => {
        const database = await db();
        const col = database.collection<StoredProduct>('products');
        // A category archive is inherited by its products.  We deliberately keep the product
        // document itself intact: historical summary queries read it independently of this list.
        const archivedGroups = await withSpan('db.groups.find', () =>
            database
                .collection('groups')
                .find({ archivedAt: { $exists: true } }, { projection: { _id: 1 }, session })
                .toArray()
        );
        const match: Filter<StoredProduct> = {
            archivedAt: { $exists: false },
            groupId: { $nin: archivedGroups.map(({ _id }) => _id.toString()) },
            ...(years.length
                ? {
                      $or: [{ years: { $exists: false } }, { years: { $size: 0 } }, { 'years.year': { $in: years } }],
                  }
                : {}),
        };
        const products = await withSpan('db.products.aggregate', () =>
            col
                .aggregate<Product>(
                    [
                        { $match: match },
                        ...productDisplayStages(true),
                        {
                            $project: {
                                _id: 0,
                                id: { $toString: '$_id' },
                                groupId: 1,
                                parentId: 1,
                                group: 1,
                                name: 1,
                                parent: 1,
                                expiryToleranceDays: 1,
                                years: 1,
                                missing: 1,
                                image: 1,
                                photo: 1,
                                variantImages: 1,
                                variantPhotos: 1,
                                updates: 1,
                                undates: 1,
                            },
                        },
                        { $sort: { group: 1, name: 1, 'years.year': 1 } },
                    ],
                    { session }
                )
                .toArray()
        );
        return products.map((product) => ({
            ...product,
            historyYears: Array.from(
                new Set(
                    [...(product.updates ?? []), ...(product.undates ?? [])].flatMap((entry) =>
                        entry.years.map(({ year }) => year)
                    )
                )
            ),
        }));
    });
}

export async function getProductsWithYears(
    session: ClientSession
): Promise<{ products: Product[]; years: number[]; summary: Summary[] }> {
    const years = getYears();
    const products = await getProducts([], session);
    const availableYears = new Set(years);
    for (const product of products) {
        for (const { year } of product.years ?? []) {
            if (year) {
                availableYears.add(year);
            }
        }
    }
    return {
        products,
        years: Array.from(availableYears).toSorted((a, b) => b - a),
        summary: products.map(summarizeCatalogProduct),
    };
}

export async function getProductVariants(
    group: string,
    name: string,
    session: ClientSession
): Promise<readonly string[] | undefined> {
    return withSpan('products.variants', async () => {
        if (!group || !name) {
            return undefined;
        }
        const col = await storedProducts();
        const filter = await productFilter(group, name, session);
        const concatVariants = {
            $concatArrays: [
                '$$value',
                { $map: { input: { $ifNull: ['$$this.amounts', []] }, as: 'a', in: '$$a.variant' } },
            ],
        };
        const collectCurrentVariants = {
            $reduce: { input: { $ifNull: ['$years', []] }, initialValue: [], in: concatVariants },
        };
        const collectUpdateVariants = {
            $reduce: { input: { $ifNull: ['$$this.years', []] }, initialValue: [], in: concatVariants },
        };
        const concatUpdateVariants = { $concatArrays: ['$$value', collectUpdateVariants] };
        const collectUpdatesVariants = {
            $reduce: { input: { $ifNull: ['$updates', []] }, initialValue: [], in: concatUpdateVariants },
        };
        return (
            await withSpan('db.products.aggregate', () =>
                col
                    .aggregate<{
                        variants?: string[];
                    }>(
                        [
                            { $match: filter },
                            ...productDisplayStages(),
                            {
                                $project: {
                                    allVariants: { $setUnion: [collectCurrentVariants, collectUpdatesVariants] },
                                },
                            },
                            { $unwind: '$allVariants' },
                            { $group: { _id: null, variants: { $addToSet: '$allVariants' } } },
                            { $project: { _id: 0, variants: 1 } },
                        ],
                        { session }
                    )
                    .next()
            )
        )?.variants;
    });
}
