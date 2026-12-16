import path from 'node:path';

// Mounted as a persistent Docker volume in production.
export const IMAGES_DIR = path.resolve(/*turbopackIgnore: true*/ process.env.IMAGES_DIR ?? 'images');
export const IMAGES_URL_PATH = '/images';

// Shard files by their ID prefix so large catalogs don't create oversized directories.
export function shardedPath(uid: string, extension: string): string {
    return path.join(/*turbopackIgnore: true*/ uid.slice(0, 2), uid.slice(2, 4), `${uid}.${extension}`);
}

export function resolveImagePath(url?: string, directory = IMAGES_DIR): string | undefined {
    if (!url?.startsWith(`${IMAGES_URL_PATH}/`)) {
        return undefined;
    }
    const rawPath = url.slice(IMAGES_URL_PATH.length + 1).split(/[?#]/, 1)[0];
    if (rawPath.startsWith('/')) {
        return undefined;
    }
    let parts: string[];
    try {
        parts = rawPath.split('/').filter(Boolean).map(decodeURIComponent);
    } catch {
        return undefined;
    }
    if (parts.some((part) => !part || part.startsWith('.') || part.includes('\0') || /[/\\]/.test(part))) {
        return undefined;
    }

    const filePath = path.resolve(/*turbopackIgnore: true*/ directory, ...parts);
    return filePath.startsWith(directory + path.sep) ? filePath : undefined;
}

export function imageUrlSuffix(url: string): string {
    const start = url.search(/[?#]/);
    return start === -1 ? '' : url.slice(start);
}

export function imageExtension(filePath: string): string {
    const extension = path.extname(filePath).slice(1).toLowerCase();
    return /^[a-z0-9]+$/.test(extension) ? extension : 'img';
}
