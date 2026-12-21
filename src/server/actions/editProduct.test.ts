import { SchemaError } from '~/schema';
import { editProductAction } from '~/server/actions/editProduct';
import { requireSession } from '~/server/auth/session';
import { CATALOG_CHANGES_COLLECTION } from '~/server/data/catalogChanges';
import { classifyImage, deleteImages, saveImage } from '~/server/data/images';
import { db } from '~/server/db';

vi.mock(import('~/server/auth/session'));
vi.mock(import('~/server/db'));
vi.mock(import('~/server/data/images'));

const source = { group: 'Uogienės', name: 'Avietės' };
const image = '/images/12/34/old.png';
const photo = '/images/12/34/old-photo.png';
const newImage = '/images/12/34/new.png';
const expected = { parent: '', expiryToleranceDays: 0, image };

describe('editProductAction', () => {
    let sourceGroupId: string;
    let targetGroupId: string;
    let productId: string;

    beforeEach(async () => {
        vi.mocked(requireSession).mockResolvedValue({ name: 'Asta', email: 'asta@example.test' });
        const database = await db();
        const groups = await database.collection('groups').insertMany([
            { group: source.group, order: 0 },
            { group: 'Daržovės', order: 1 },
        ]);
        sourceGroupId = groups.insertedIds[0].toString();
        targetGroupId = groups.insertedIds[1].toString();
        const { insertedId } = await database
            .collection('products')
            .insertOne({ groupId: sourceGroupId, name: source.name, image, photo });
        productId = insertedId.toString();
    });

    afterEach(async () => {
        await (await db()).dropDatabase();
        vi.resetAllMocks();
    });

    it('requires authentication before editing a catalog record', async () => {
        vi.mocked(requireSession).mockRejectedValueOnce(new Error(SchemaError.Unauthorized));

        await expect(editProductAction({ source, target: { ...source, ...expected }, expected })).rejects.toThrow(
            SchemaError.Unauthorized
        );
    });

    it('checks for archived or edited products before changing files or saving', async () => {
        const database = await db();
        await database
            .collection('products')
            .updateOne({ groupId: sourceGroupId, name: source.name }, { $set: { expiryToleranceDays: 5 } });
        const target = { ...source, ...expected, image: '' };

        await expect(editProductAction({ source, target, expected })).resolves.toStrictEqual({ conflict: true });

        await (await db()).collection('groups').updateOne({ group: source.group }, { $set: { archivedAt: 1 } });

        await expect(
            editProductAction({ source, target, expected: { ...expected, expiryToleranceDays: 5 } })
        ).resolves.toStrictEqual({
            conflict: true,
        });

        expect(deleteImages).not.toHaveBeenCalled();
        await expect((await db()).collection(CATALOG_CHANGES_COLLECTION).countDocuments()).resolves.toBe(0);
    });

    it('moves a product together with its parent and expiry settings and emits one event', async () => {
        const database = await db();
        const { insertedId: parentId } = await database
            .collection('products')
            .insertOne({ groupId: targetGroupId, name: 'Morkos' });
        const target = { group: 'Daržovės', name: 'Miško avietės', parent: 'Morkos', expiryToleranceDays: 14 };

        await expect(editProductAction({ source, target, expected })).resolves.toBeUndefined();

        await expect(
            database.collection('products').findOne({ groupId: sourceGroupId, name: source.name })
        ).resolves.toBeNull();
        await expect(
            database
                .collection('products')
                .findOne({ groupId: target.group === source.group ? sourceGroupId : targetGroupId, name: target.name })
        ).resolves.toMatchObject({
            groupId: targetGroupId,
            name: target.name,
            parentId: parentId.toString(),
            expiryToleranceDays: target.expiryToleranceDays,
            image,
            photo,
        });
        await expect(database.collection(CATALOG_CHANGES_COLLECTION).find().toArray()).resolves.toMatchObject([
            { actor: { name: 'Asta' }, detail: { kind: 'product-updated', name: target.name } },
        ]);
    });

    it('rejects a move into a missing group', async () => {
        const target = { ...source, ...expected, group: 'Nerasta' };

        await expect(editProductAction({ source, target, expected })).resolves.toStrictEqual({ conflict: true });
    });

    it('never applies an old draft to a different product that reused its name', async () => {
        const database = await db();
        const products = database.collection('products');
        const original = await products.findOne({ groupId: sourceGroupId, name: source.name });
        await products.updateOne({ _id: original!._id }, { $set: { name: 'Miško avietės' } });
        const { insertedId: replacementId } = await products.insertOne({
            groupId: sourceGroupId,
            name: source.name,
            image,
            photo,
        });

        await expect(
            editProductAction({
                source: { ...source, productId, groupId: sourceGroupId },
                target: { ...source, groupId: sourceGroupId, parent: '', parentId: null, expiryToleranceDays: 14 },
                expected: { ...expected, parentId: null },
            })
        ).resolves.toStrictEqual({ conflict: true });

        const after = await products.find({ _id: { $in: [original!._id, replacementId] } }).toArray();

        expect(after).toHaveLength(2);
        expect(after.every((record) => record.expiryToleranceDays === undefined)).toBe(true);
        await expect(database.collection(CATALOG_CHANGES_COLLECTION).countDocuments()).resolves.toBe(0);
    });

    it('sets and clears the selected parent by ID after its name changed', async () => {
        const database = await db();
        const products = database.collection('products');
        const { insertedId } = await products.insertOne({ groupId: sourceGroupId, name: 'Naujas pavadinimas' });
        const parentId = insertedId.toString();
        await products.insertOne({ groupId: sourceGroupId, name: 'Senas pavadinimas' });
        const identity = { ...source, groupId: sourceGroupId };
        const parentless = { ...expected, parentId: null };
        const target = { ...identity, parent: 'Senas pavadinimas', parentId, expiryToleranceDays: 0 };

        await expect(
            editProductAction({
                source: { ...identity, productId },
                expected: parentless,
                target,
            })
        ).resolves.toBeUndefined();
        await expect(products.findOne({ groupId: sourceGroupId, name: source.name })).resolves.toMatchObject({
            parentId,
        });

        await expect(
            editProductAction({
                source: { ...identity, productId },
                expected: { ...parentless, parentId },
                target: { ...target, parent: '', parentId: null },
            })
        ).resolves.toBeUndefined();
        await expect(products.findOne({ groupId: sourceGroupId, name: source.name })).resolves.not.toHaveProperty(
            'parentId'
        );
    });

    it('cleans up the old image only after committing its replacement', async () => {
        vi.mocked(saveImage).mockResolvedValueOnce(newImage);
        vi.mocked(classifyImage).mockResolvedValueOnce({ image: newImage });
        vi.mocked(deleteImages).mockImplementationOnce(async () => {
            await expect(
                (await db()).collection('products').findOne({ groupId: sourceGroupId, name: source.name })
            ).resolves.toMatchObject({
                image: newImage,
            });
        });

        await expect(
            editProductAction({
                source,
                target: { ...source, ...expected, image: 'data:image/png;base64,new-image' },
                expected,
            })
        ).resolves.toBeUndefined();

        expect(deleteImages).toHaveBeenCalledExactlyOnceWith(image, photo);
    });

    it('cleans up an unfinished replacement and rolls back the product changes when image processing fails', async () => {
        vi.mocked(saveImage).mockResolvedValueOnce(newImage);
        vi.mocked(classifyImage).mockRejectedValueOnce(new Error('Image processing failed'));
        const target = { ...source, ...expected, name: 'Miško avietės', image: 'data:image/png;base64,new-image' };

        await expect(editProductAction({ source, target, expected })).rejects.toThrow('Image processing failed');

        expect(deleteImages).toHaveBeenCalledExactlyOnceWith(newImage, undefined);

        const database = await db();

        await expect(
            database.collection('products').findOne({ groupId: sourceGroupId, name: source.name })
        ).resolves.toMatchObject({ image, photo });
        await expect(
            database
                .collection('products')
                .findOne({ groupId: target.group === source.group ? sourceGroupId : targetGroupId, name: target.name })
        ).resolves.toBeNull();
        await expect(database.collection(CATALOG_CHANGES_COLLECTION).countDocuments()).resolves.toBe(0);
    });
});
