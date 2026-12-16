import { ObjectId } from 'mongodb';

import { convertLegacyCatalog } from '~/server/catalogMigration';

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
