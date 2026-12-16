import { MongoError } from 'mongodb';

import { classifyImage, deleteImages, saveImage, type ClassifiedImage } from '~/server/data/images';

export type DeferImageDeletion = (when: 'commit' | 'abort', image?: string, photo?: string) => void;

/** Keep the previous image available until the database has confirmed the replacement. */
export async function withDeferredImageDeletion(apply: (defer: DeferImageDeletion) => Promise<void>): Promise<void> {
    const files = { commit: new Set<string>(), abort: new Set<string>() };
    try {
        await apply((when, image, photo) => {
            if (image) {
                files[when].add(image);
            }
            if (photo) {
                files[when].add(photo);
            }
        });
    } catch (error) {
        if (!(error instanceof MongoError && error.hasErrorLabel('UnknownTransactionCommitResult'))) {
            await Promise.all([...files.abort].map((image) => deleteImages(image)));
        }
        throw error;
    }
    await Promise.all([...files.commit].map((image) => deleteImages(image)));
}

// Resolves the image/photo pair to persist: uploads and classifies a freshly-dropped data URL
// (deleting the file(s) it replaces), deletes the file(s) when the image was removed, or keeps
// the previous image/photo pair as-is when unchanged. The client sends a fresh upload, the
// existing URL, or an empty string.
export async function resolveImage(
    image: string,
    previousImage?: string,
    previousPhoto?: string,
    defer?: DeferImageDeletion
): Promise<Partial<ClassifiedImage>> {
    async function removePrevious() {
        if (defer) {
            defer('commit', previousImage, previousPhoto);
        } else {
            await deleteImages(previousImage, previousPhoto);
        }
    }
    if (image.startsWith('data:')) {
        const saved = await saveImage(image);
        defer?.('abort', saved);
        const classified = await classifyImage(saved);
        defer?.('abort', classified.image, classified.photo);
        await removePrevious();
        return classified;
    }
    if (image !== previousImage) {
        await removePrevious();
        return {};
    }
    return { image: previousImage, ...(previousPhoto ? { photo: previousPhoto } : {}) };
}

// Turns a resolved image/photo pair into the update to apply for a given pair of field names -
// each field is $set when present, $unset when not, so a removed image/photo doesn't linger.
export function imageFieldUpdate(
    resolved: Partial<ClassifiedImage>,
    imageField: string,
    photoField: string
): { $set: Record<string, string>; $unset: Record<string, 1> } {
    const $set: Record<string, string> = {};
    const $unset: Record<string, 1> = {};
    if (resolved.image) {
        $set[imageField] = resolved.image;
    } else {
        $unset[imageField] = 1;
    }
    if (resolved.photo) {
        $set[photoField] = resolved.photo;
    } else {
        $unset[photoField] = 1;
    }
    return { $set, $unset };
}
