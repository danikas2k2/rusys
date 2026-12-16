import { CATALOG_CONFLICT, isCatalogConflict, matchesProduct, productKeyParts } from '~/common/catalog';

describe('catalog conflicts', () => {
    it('recognizes a conflict after serialization', () => {
        expect(isCatalogConflict(JSON.parse(JSON.stringify(CATALOG_CONFLICT)))).toBe(true);
    });

    it.each([undefined, null, true, {}, { conflict: false }, { conflict: 'true' }])(
        'rejects %j as a conflict',
        (result) => {
            expect(isCatalogConflict(result)).toBe(false);
        }
    );
});

describe('product identity', () => {
    const names = { group: 'Fruit', name: 'Apple' };
    const productId = '1234567890abcdef12345678';
    const identity = { ...names, productId };

    it('keeps the same match and cache key after a move and rename', () => {
        const renamed = { group: 'Orchard', name: 'Gala' };

        expect(matchesProduct({ ...renamed, id: productId }, identity)).toBe(true);
        expect(productKeyParts(identity)).toStrictEqual([productId]);
        expect(productKeyParts({ ...renamed, productId })).toStrictEqual(productKeyParts(identity));
    });

    it('never matches a replacement by name when a product ID was requested', () => {
        expect(matchesProduct({ ...names, id: 'abcdef1234567890abcdef12' }, identity)).toBe(false);
        expect(matchesProduct(names, identity)).toBe(false);
    });

    it('uses both group and product name for legacy requests without an ID', () => {
        expect(matchesProduct({ ...names, id: productId }, names)).toBe(true);
        expect(matchesProduct({ ...names, group: 'Orchard' }, names)).toBe(false);
        expect(matchesProduct({ ...names, name: 'Pear' }, names)).toBe(false);
        expect(productKeyParts(names)).toStrictEqual([names.group, names.name]);
    });
});
