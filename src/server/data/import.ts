import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import JSZip from 'jszip';
import type { ClientSession } from 'mongodb';

import { MAX_IMPORT_FILE_SIZE } from '~/common/utils/files';
import type { SerializedArchiveData } from '~/schema';
import { convertLegacyCatalog } from '~/server/catalogMigration';
import { DATA_ENTRY, IMAGES_ENTRY_PREFIX } from '~/server/data/archive';
import { rewriteImageReferences } from '~/server/data/catalogImageReferences';
import { imageExtension, imageUrlSuffix, resolveImagePath } from '~/server/data/imagePaths';
import { IMAGES_DIR, IMAGES_URL_PATH, shardedPath } from '~/server/data/images';
import { db } from '~/server/db';

const IMAGE_ENTRY_PATTERN = /^images\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{32}\.[a-z0-9]+$/;

export interface ImportArchiveImage {
    relativePath: string;
    content: Buffer;
}

export interface ImportArchive {
    /** Untrusted decoded JSON; the import handler validates the legacy wire format before performing writes. */
    data: unknown;
    images: ImportArchiveImage[];
}

export class ImportImageSizeLimitError extends Error {}

export async function readImportArchive(
    buffer: Buffer,
    maxDecodedBytes = MAX_IMPORT_FILE_SIZE
): Promise<ImportArchive> {
    let remainingBytes = maxDecodedBytes;
    function readEntry(entry: JSZip.JSZipObject): Promise<Buffer> {
        return new Promise((resolve, reject) => {
            const chunks: Buffer[] = [];
            const stream = entry.nodeStream();
            stream.on('error', reject);
            stream.on('end', () => resolve(Buffer.concat(chunks)));
            stream.on('data', (chunk: Buffer) => {
                remainingBytes -= chunk.length;
                if (remainingBytes < 0) {
                    stream.pause();
                    reject(new Error('Decoded archive exceeds the import size limit'));
                    return;
                }
                chunks.push(chunk);
            });
        });
    }

    const zip = await JSZip.loadAsync(buffer);
    const dataEntry = zip.file(DATA_ENTRY);
    if (!dataEntry) {
        throw new Error(`Archive is missing ${DATA_ENTRY}`);
    }
    const data: unknown = JSON.parse((await readEntry(dataEntry)).toString('utf8'));

    const images: ImportArchiveImage[] = [];
    for (const [entryPath, entry] of Object.entries(zip.files)) {
        if (entry.dir || !IMAGE_ENTRY_PATTERN.test(entryPath)) {
            continue;
        }
        images.push({
            relativePath: entryPath.slice(IMAGES_ENTRY_PREFIX.length),
            content: await readEntry(entry),
        });
    }

    return { data, images };
}

/** Gives every local image slot its own file, even when an older archive shared a URL. */
export async function prepareImportImages(
    data: SerializedArchiveData,
    images: readonly ImportArchiveImage[],
    maxRestoredBytes = MAX_IMPORT_FILE_SIZE
): Promise<{ data: SerializedArchiveData; images: ImportArchiveImage[] }> {
    const archived = new Map(images.map(({ relativePath, content }) => [relativePath, content]));
    const restoredImages: ImportArchiveImage[] = [];
    let remainingBytes = maxRestoredBytes;

    async function restore(url: string): Promise<string> {
        const source = resolveImagePath(url, IMAGES_DIR);
        if (!source) {
            return url;
        }
        const uid = randomUUID().replaceAll('-', '');
        const relativePath = shardedPath(uid, imageExtension(source));
        const content =
            archived.get(path.relative(IMAGES_DIR, source)) ??
            (await fs.readFile(source).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== 'ENOENT' && error.code !== 'EISDIR') {
                    throw error;
                }
                return undefined;
            }));
        if (content) {
            remainingBytes -= content.length;
            if (remainingBytes < 0) {
                throw new ImportImageSizeLimitError('Restored images exceed the import size limit');
            }
            restoredImages.push({ relativePath, content });
        }
        return `${IMAGES_URL_PATH}/${relativePath}${imageUrlSuffix(url)}`;
    }

    const groups: SerializedArchiveData['groups'][number][] = [];
    const products: SerializedArchiveData['products'][number][] = [];
    for (const group of data.groups) {
        groups.push(await rewriteImageReferences(group, restore));
    }
    for (const product of data.products) {
        products.push(await rewriteImageReferences(product, restore));
    }

    return { data: { ...data, groups, products }, images: restoredImages };
}

async function hasMatchingImage(filePath: string, content: Buffer): Promise<boolean> {
    const existing = await fs.readFile(filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
            throw error;
        }
        return undefined;
    });
    if (existing && !existing.equals(content)) {
        throw new Error('Imported image conflicts with an existing file');
    }
    return existing !== undefined;
}

export async function writeImportImages(images: readonly ImportArchiveImage[]): Promise<void> {
    const missing: { filePath: string; content: Buffer }[] = [];
    for (const { relativePath, content } of images) {
        const filePath = path.join(IMAGES_DIR, relativePath);
        if (!(await hasMatchingImage(filePath, content))) {
            missing.push({ filePath, content });
        }
    }
    if (!missing.length) {
        return;
    }

    await fs.mkdir(IMAGES_DIR, { recursive: true });
    const staging = await fs.mkdtemp(path.join(IMAGES_DIR, '.import-'));
    const published: string[] = [];
    try {
        for (const [index, { content }] of missing.entries()) {
            await fs.writeFile(path.join(staging, String(index)), content);
        }
        for (const [index, { filePath, content }] of missing.entries()) {
            await fs.mkdir(path.dirname(filePath), { recursive: true });
            // Publish only complete files and keep existing image URLs immutable.
            try {
                await fs.link(path.join(staging, String(index)), filePath);
                published.push(filePath);
            } catch (error) {
                if (
                    (error as NodeJS.ErrnoException).code !== 'EEXIST' ||
                    !(await hasMatchingImage(filePath, content))
                ) {
                    throw error;
                }
            }
        }
    } catch (error) {
        await Promise.allSettled(published.map((filePath) => fs.unlink(filePath)));
        throw error;
    } finally {
        await fs.rm(staging, { recursive: true, force: true });
    }
}

/** Atomically replaces the catalog while preserving other collections and existing indexes. */
export async function importEverything(
    { products, variants, groups }: SerializedArchiveData,
    restoreImages: () => Promise<void>,
    recordChange?: (session: ClientSession) => Promise<void>
): Promise<void> {
    const database = await db();
    const converted = convertLegacyCatalog({ products, variants, groups });
    await database.client.withSession((session) =>
        session.withTransaction(
            async () => {
                // Make concurrent imports conflict even when the catalog is empty.
                await database
                    .collection<{ _id: string; revision: number }>('catalog_imports')
                    .updateOne({ _id: 'catalog' }, { $inc: { revision: 1 } }, { session, upsert: true });
                const catalog = [
                    { name: 'products', documents: converted.products },
                    { name: 'variants', documents: converted.variants },
                    { name: 'groups', documents: converted.groups },
                ];
                for (const { name, documents } of catalog) {
                    const collection = database.collection(name);
                    await collection.deleteMany({}, { session });
                    if (documents.length) {
                        await collection.insertMany(documents, { session, ignoreUndefined: true });
                    }
                }
                await restoreImages();
                await recordChange?.(session);
            },
            { writeConcern: { w: 'majority' } }
        )
    );
}
