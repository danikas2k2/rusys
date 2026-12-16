import { deleteGroupSchema, renameGroupSchema, reorderGroupsSchema, updateGroupSchema } from '~/schema/groups';

describe('group schemas', () => {
    it('normalizes identities and keeps partial updates partial', () => {
        expect(updateGroupSchema.parse({ group: ' A ', review: false, image: '' })).toStrictEqual({
            group: 'A',
            review: false,
            image: '',
        });
        expect(renameGroupSchema.parse({ group: ' A ', targetGroup: ' B ' })).toStrictEqual({
            group: 'A',
            targetGroup: 'B',
        });
        expect(deleteGroupSchema.parse({ group: ' A ' })).toStrictEqual({ group: 'A' });
    });

    it.each([
        { group: '' },
        { group: '   ' },
        { group: 'A:B' },
        { group: 1 },
        { group: 'A', annual: null },
        { group: 'A', review: 'true' },
        { group: 'A', image: 42 },
        { group: 'A', update: { annual: true } },
    ])('rejects malformed group changes %j', (request) => {
        expect(updateGroupSchema.safeParse(request).success).toBe(false);
    });

    it('accepts a category ID for reordering and rejects a name in ID mode', () => {
        const id = '000000000000000000000001';
        const request = { groups: { [id]: 1 }, byId: true };

        expect(reorderGroupsSchema.parse(request)).toStrictEqual(request);
        expect(reorderGroupsSchema.safeParse({ ...request, groups: { A: 1 } }).success).toBe(false);
    });

    it('rejects empty or non-finite orders', () => {
        expect(reorderGroupsSchema.safeParse({ groups: {} }).success).toBe(false);
        expect(reorderGroupsSchema.safeParse({ groups: { A: Infinity } }).success).toBe(false);
    });

    it('rejects unknown reorder fields', () => {
        expect(reorderGroupsSchema.safeParse({ groups: { A: 0 }, user: 'client' }).success).toBe(false);
    });
});
