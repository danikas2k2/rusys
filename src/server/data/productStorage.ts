import { ObjectId, type ClientSession, type Document } from 'mongodb';

import type { Product, VariantAmount, YearAmounts } from '~/schema';
import { findGroupId } from '~/server/data/catalogReferences';
import { db } from '~/server/db';

export type StoredAmount = Omit<VariantAmount, 'variant'> & { variantId: string };
export type StoredYear<T extends YearAmounts = YearAmounts> = Omit<T, 'amounts'> & {
    amounts: readonly StoredAmount[];
};
type StoredHistory<T extends readonly { years: readonly YearAmounts[] }[]> = readonly (Omit<T[number], 'years'> & {
    years: readonly StoredYear[];
})[];

export type StoredProduct = Omit<Product, 'group' | 'parent' | 'years' | 'updates' | 'undates'> & {
    groupId: string;
    parentId?: string;
    variantImagesChecked?: Readonly<Record<string, boolean>>;
    years?: readonly StoredYear<NonNullable<Product['years']>[number]>[];
    updates?: StoredHistory<NonNullable<Product['updates']>>;
    undates?: StoredHistory<NonNullable<Product['undates']>>;
};

export async function productFilter(group: string, name: string, session: ClientSession) {
    return { groupId: (await findGroupId(group, session, true)) ?? '', name };
}

export function productRequestFilter(
    { group, name, productId }: { group: string; name: string; productId?: string },
    session: ClientSession
) {
    return productId ? { _id: new ObjectId(productId) } : productFilter(group, name, session);
}

export async function storedProducts() {
    return (await db()).collection<StoredProduct>('products');
}

export function toStoredAmount({ variant, ...amount }: VariantAmount): StoredAmount {
    return { ...amount, variantId: variant };
}

export function fromStoredAmount({ variantId, ...amount }: StoredAmount): VariantAmount {
    return { ...amount, variant: variantId };
}

function toStoredYear<T extends YearAmounts>({ amounts, ...year }: T): StoredYear<T> {
    return { ...year, amounts: amounts.map(toStoredAmount) };
}

export function fromStoredYear<T extends StoredYear>({
    amounts,
    ...year
}: T): Omit<T, 'amounts'> & { amounts: VariantAmount[] } {
    return { ...year, amounts: amounts.map(fromStoredAmount) };
}

export function toStoredHistory<T extends { years: readonly YearAmounts[] }>({
    years,
    ...entry
}: T): Omit<T, 'years'> & { years: StoredYear[] } {
    return { ...entry, years: years.map(toStoredYear) };
}

function variantName(reference: string): Document {
    return {
        $let: {
            vars: {
                match: {
                    $first: {
                        $filter: {
                            input: '$_variants',
                            as: 'variant',
                            cond: { $eq: [{ $toString: '$$variant._id' }, reference] },
                        },
                    },
                },
            },
            in: '$$match.variant',
        },
    };
}

function displayYears(field: string): Document {
    return {
        $map: {
            input: field,
            as: 'year',
            in: {
                $mergeObjects: [
                    '$$year',
                    {
                        amounts: {
                            $map: {
                                input: '$$year.amounts',
                                as: 'amount',
                                in: { $mergeObjects: ['$$amount', { variant: variantName('$$amount.variantId') }] },
                            },
                        },
                    },
                ],
            },
        },
    };
}

function displayHistory(field: string): Document {
    return {
        $map: {
            input: field,
            as: 'entry',
            in: { $mergeObjects: ['$$entry', { years: displayYears('$$entry.years') }] },
        },
    };
}

function displayImageMap(field: string): Document {
    return {
        $arrayToObject: {
            $map: {
                input: { $objectToArray: field },
                as: 'image',
                in: { k: variantName('$$image.k'), v: '$$image.v' },
            },
        },
    };
}

/** Project the stored IDs into the existing API and archive vocabulary within the read snapshot. */
export function productDisplayStages(keepCatalogIds = false): Document[] {
    const resolveId = (field: string) => ({ $convert: { input: field, to: 'objectId', onError: null } });
    const display = (field: string, value: Document) => ({
        $cond: [{ $eq: [{ $type: `$${field}` }, 'missing'] }, '$$REMOVE', value],
    });
    return [
        { $set: { _groupObjectId: resolveId('$groupId'), _parentObjectId: resolveId('$parentId') } },
        { $lookup: { from: 'groups', localField: '_groupObjectId', foreignField: '_id', as: '_group' } },
        { $lookup: { from: 'products', localField: '_parentObjectId', foreignField: '_id', as: '_parent' } },
        { $lookup: { from: 'variants', localField: 'groupId', foreignField: 'groupId', as: '_variants' } },
        {
            $set: {
                group: { $first: '$_group.group' },
                parent: { $first: '$_parent.name' },
                years: display('years', displayYears('$years')),
                updates: display('updates', displayHistory('$updates')),
                undates: display('undates', displayHistory('$undates')),
                variantImages: display('variantImages', displayImageMap('$variantImages')),
                variantPhotos: display('variantPhotos', displayImageMap('$variantPhotos')),
                variantImagesChecked: display('variantImagesChecked', displayImageMap('$variantImagesChecked')),
            },
        },
        {
            $unset: [
                '_group',
                '_parent',
                '_variants',
                '_groupObjectId',
                '_parentObjectId',
                ...(keepCatalogIds
                    ? []
                    : [
                          'groupId',
                          'parentId',
                          'years.amounts.variantId',
                          'updates.years.amounts.variantId',
                          'undates.years.amounts.variantId',
                      ]),
            ],
        },
    ];
}
