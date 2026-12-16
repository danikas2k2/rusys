import { setTimeout } from 'node:timers/promises';

import { MongoServerError } from 'mongodb';

import { CATALOG_CONFLICT, type CatalogConflictResult } from '~/common/catalog';

export class CatalogConflict extends Error {}

function isTransientWriteError(error: unknown): boolean {
    return (
        error instanceof MongoServerError &&
        !error.hasErrorLabel('UnknownTransactionCommitResult') &&
        (error.code === 112 || error.code === 24 || error.hasErrorLabel('TransientTransactionError'))
    );
}

/** A retry starts a fresh transaction and rechecks the expected values before writing. */
async function retryCatalogWrite<T>(apply: () => Promise<T>): Promise<T> {
    const delays = [25, 75, 150];
    for (const delay of delays) {
        try {
            return await apply();
        } catch (error) {
            if (!isTransientWriteError(error)) {
                throw error;
            }
            await setTimeout(delay);
        }
    }
    return apply();
}

export async function reportCatalogConflict<T>(
    guarded: boolean,
    mutate: () => Promise<T>
): Promise<T | CatalogConflictResult> {
    try {
        return await (guarded ? retryCatalogWrite(mutate) : mutate());
    } catch (error) {
        if (guarded && (error instanceof CatalogConflict || isTransientWriteError(error))) {
            return CATALOG_CONFLICT;
        }
        throw error;
    }
}
