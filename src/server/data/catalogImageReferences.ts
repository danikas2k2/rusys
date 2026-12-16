interface ImageReferences {
    image?: string;
    photo?: string;
    variantImages?: Readonly<Record<string, string>>;
    variantPhotos?: Readonly<Record<string, string>>;
}

type RewriteImage = (url: string, field: readonly string[]) => Promise<string>;

/** Rewrites separate file slots independently, including per-product variant files. */
export async function rewriteImageReferences<T extends ImageReferences>(record: T, rewrite: RewriteImage): Promise<T> {
    const changes: ImageReferences = {};
    for (const field of ['image', 'photo'] as const) {
        const url = record[field];
        if (typeof url === 'string' && url) {
            const replacement = await rewrite(url, [field]);
            if (replacement !== url) {
                changes[field] = replacement;
            }
        }
    }
    for (const field of ['variantImages', 'variantPhotos'] as const) {
        const urls = record[field];
        if (!urls) {
            continue;
        }
        const replacements = new Map<string, string>();
        for (const [variant, url] of Object.entries(urls)) {
            const replacement = typeof url === 'string' && url ? await rewrite(url, [field, variant]) : url;
            if (replacement !== url) {
                replacements.set(variant, replacement);
            }
        }
        if (replacements.size) {
            changes[field] = { ...urls, ...Object.fromEntries(replacements) };
        }
    }
    return Object.keys(changes).length ? { ...record, ...changes } : record;
}
