import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import JSZip from 'jszip';

import { IMAGES_DIR } from '~/server/data/images';
import { prepareImportImages, readImportArchive, writeImportImages } from '~/server/data/import';

const writtenPaths: string[] = [];

describe('catalog import', () => {
    afterEach(async () => {
        await Promise.all(writtenPaths.map((filePath) => fs.rm(filePath, { force: true }).catch(() => undefined)));
        writtenPaths.length = 0;
    });

    describe('readImportArchive', () => {
        it('parses data.json and returns valid sharded image entries', async () => {
            const uid = 'a'.repeat(32);
            const zip = new JSZip();
            zip.file('data.json', JSON.stringify({ products: [], groups: [], variants: [] }));
            zip.file(`images/ab/cd/${uid}.png`, 'image-bytes');
            const buffer = await zip.generateAsync({ type: 'nodebuffer' });

            const result = await readImportArchive(buffer);

            expect(result.data).toStrictEqual({ products: [], groups: [], variants: [] });
            expect(result.images).toStrictEqual([
                { relativePath: `ab/cd/${uid}.png`, content: Buffer.from('image-bytes') },
            ]);
        });

        it('ignores entries that do not match the sharded image path pattern', async () => {
            const zip = new JSZip();
            zip.file('data.json', JSON.stringify({ products: [], groups: [], variants: [] }));
            zip.file('images/../../etc/passwd', 'malicious');
            zip.file('images/not-sharded.png', 'malicious');
            zip.file('readme.txt', 'not an image');
            const buffer = await zip.generateAsync({ type: 'nodebuffer' });

            const result = await readImportArchive(buffer);

            expect(result.images).toStrictEqual([]);
        });

        it('enforces a shared decoded size limit across data and image entries', async () => {
            const zip = new JSZip();
            const data = JSON.stringify({ products: [], groups: [], variants: [] });
            zip.file('data.json', data);
            zip.file('images/ab/cd/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png', 'test image');
            const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });

            await expect(readImportArchive(buffer, Buffer.byteLength(data) + 5)).rejects.toThrow('import size limit');
        });

        it('throws when data.json is missing', async () => {
            const zip = new JSZip();
            zip.file('images/ab/cd/whatever.png', 'x');
            const buffer = await zip.generateAsync({ type: 'nodebuffer' });

            await expect(readImportArchive(buffer)).rejects.toThrow('Archive is missing data.json');
        });

        it('throws when the archive is not a valid zip', async () => {
            await expect(readImportArchive(Buffer.from('not a zip'))).rejects.toThrow(/.+/);
        });
    });

    describe('prepareImportImages', () => {
        it('restores a resized URL from its canonical archive entry', async () => {
            const relativePath = 'ab/cd/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png';
            const data = {
                products: [{ group: 'A', name: 'P', image: `/images/${relativePath}?w=64#preview` }],
                groups: [],
                variants: [],
            };
            const content = Buffer.from('archive image');
            const restored = await prepareImportImages(data, [{ relativePath, content }]);

            expect(restored.images).toHaveLength(1);
            expect(restored.images[0].content).toStrictEqual(content);
            expect(restored.data.products[0].image).toBe(`/images/${restored.images[0].relativePath}?w=64#preview`);
        });

        it('counts each restored copy against the import size limit', async () => {
            const relativePath = 'ab/cd/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png';
            const image = `/images/${relativePath}`;
            const data = { products: [{ group: 'A', name: 'P', image, photo: image }], groups: [], variants: [] };
            const images = [{ relativePath, content: Buffer.from('1234') }];

            await expect(prepareImportImages(data, images, 7)).rejects.toThrow('import size limit');

            const prepared = await prepareImportImages(data, images, 8);

            expect(prepared.images.map(({ content }) => content)).toStrictEqual([images[0].content, images[0].content]);
        });

        it('copies local files omitted from older archives and preserves external URLs', async () => {
            const relativePath = 'ef/ab/efabaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg';
            const filePath = path.join(IMAGES_DIR, relativePath);
            await fs.mkdir(path.dirname(filePath), { recursive: true });
            await fs.writeFile(filePath, 'old catalog bytes');
            writtenPaths.push(filePath);
            const image = `/images/${relativePath}`;
            const photo = 'https://example.com/photo.jpg';
            const archive = {
                groups: [{ group: 'A', order: 0, image, photo }],
                products: [{ group: 'A', name: 'P', image }],
                variants: [],
            };

            const prepared = await prepareImportImages(archive, []);

            const group = prepared.data.groups[0];
            const product = prepared.data.products[0];

            expect(group.photo).toBe(photo);
            expect(new Set([image, group.image, product.image]).size).toBe(3);
            expect(prepared.images).toHaveLength(2);
            expect(prepared.images.every(({ content }) => content.equals(Buffer.from('old catalog bytes')))).toBe(true);
        });

        it('assigns independent URLs without publishing bytes when old image sources are gone', async () => {
            await fs.mkdir(IMAGES_DIR, { recursive: true });
            const directory = await fs.mkdtemp(path.join(IMAGES_DIR, 'import-image-test-'));
            try {
                const missingImage = `/images/${path.basename(directory)}/missing.png`;
                const archive = {
                    products: [
                        {
                            group: 'A',
                            name: 'P',
                            image: missingImage,
                            photo: `/images/${path.basename(directory)}`,
                        },
                    ],
                    groups: [{ group: 'A', order: 0, image: missingImage }],
                    variants: [],
                };
                const prepared = await prepareImportImages(archive, []);
                const product = prepared.data.products[0];
                const group = prepared.data.groups[0];

                expect(prepared.images).toStrictEqual([]);
                expect(new Set([missingImage, product.image, group.image]).size).toBe(3);
                expect(product.photo).not.toBe(archive.products[0].photo);
            } finally {
                await fs.rm(directory, { recursive: true, force: true });
            }
        });
    });

    describe('writeImportImages', () => {
        it('writes images to their sharded on-disk paths', async () => {
            const uid = 'b'.repeat(32);
            await writeImportImages([{ relativePath: `ab/cd/${uid}.png`, content: Buffer.from('written-bytes') }]);
            writtenPaths.push(path.join(IMAGES_DIR, 'ab', 'cd', `${uid}.png`));

            const contents = await fs.readFile(path.join(IMAGES_DIR, 'ab', 'cd', `${uid}.png`));

            expect(contents.toString()).toBe('written-bytes');
        });

        it('removes a published file when publishing a later file fails', async () => {
            const images = [randomUUID(), randomUUID()].map((uid) => ({
                relativePath: `ab/cd/${uid.replaceAll('-', '')}.png`,
                content: Buffer.from(uid),
            }));
            const paths = images.map(({ relativePath }) => path.join(IMAGES_DIR, relativePath));
            writtenPaths.push(...paths);
            const realLink = fs.link;
            const link = vi
                .spyOn(fs, 'link')
                .mockImplementationOnce(realLink)
                .mockRejectedValueOnce(new Error('disk error'));
            try {
                await expect(writeImportImages(images)).rejects.toThrow('disk error');
                expect(link).toHaveBeenCalledTimes(2);
                await expect(fs.access(paths[0])).rejects.toMatchObject({ code: 'ENOENT' });
                await expect(fs.access(paths[1])).rejects.toMatchObject({ code: 'ENOENT' });
            } finally {
                link.mockRestore();
            }
        });

        it('reuses a previously published file on retry and refuses to replace it with different bytes', async () => {
            const relativePath = `ab/cd/${randomUUID().replaceAll('-', '')}.png`;
            const entry = { relativePath, content: Buffer.from('initial bytes') };
            const filePath = path.join(IMAGES_DIR, relativePath);
            writtenPaths.push(filePath);

            await writeImportImages([entry]);

            await expect(writeImportImages([entry])).resolves.toBeUndefined();
            await expect(writeImportImages([{ ...entry, content: Buffer.from('different bytes') }])).rejects.toThrow(
                'Imported image conflicts with an existing file'
            );
            await expect(fs.readFile(filePath)).resolves.toStrictEqual(entry.content);
        });

        it('accepts a matching file published concurrently', async () => {
            const relativePath = `ab/cd/${randomUUID().replaceAll('-', '')}.png`;
            const content = Buffer.from('published bytes');
            const filePath = path.join(IMAGES_DIR, relativePath);
            writtenPaths.push(filePath);
            const linkFile = fs.link;
            const link = vi.spyOn(fs, 'link').mockImplementationOnce(async (source, target) => {
                await fs.writeFile(target, content, { flag: 'wx' });
                await linkFile(source, target);
            });
            try {
                await expect(writeImportImages([{ relativePath, content }])).resolves.toBeUndefined();
                await expect(fs.readFile(filePath)).resolves.toStrictEqual(content);
            } finally {
                link.mockRestore();
            }
        });

        it('does nothing for an empty list', async () => {
            await expect(writeImportImages([])).resolves.toBeUndefined();
        });
    });
});
