import { MongoClient, type ClientSession, type Db, type TransactionOptions } from 'mongodb';

import { assertCatalogSchema } from '~/server/catalogMigration';

/**
 * Create missing indexes for the collections in the database.
 *
 * @param database The database to create indexes for.
 */
export async function createMissingIndexes(database: Db): Promise<void> {
    await Promise.all([
        database.collection('products').createIndexes([
            { key: { groupId: 1 }, name: 'group_id', background: true },
            { key: { parentId: 1 }, name: 'parent_id', sparse: true, background: true },
            { key: { name: 1 }, name: 'name', background: true },
            { key: { 'years.year': 1 }, name: 'year', background: true },
            { key: { groupId: 1, name: 1 }, name: 'group_id_name', unique: true, background: true },
            {
                key: { groupId: 1, name: 1, 'years.year': 1 },
                name: 'group_id_name_year',
                unique: true,
                background: true,
            },
            {
                key: { groupId: 1, name: 1, 'years.year': 1, 'years.amounts.variantId': 1 },
                name: 'group_id_name_year_variant_id',
                unique: true,
                background: true,
            },
            { key: { 'updates.time': -1 }, name: 'update_time', background: true },
            {
                key: { groupId: 1, name: 1, 'updates.time': -1, 'updates.years.year': 1 },
                name: 'group_id_name_time_year',
                unique: true,
                background: true,
            },
            {
                key: {
                    groupId: 1,
                    name: 1,
                    'updates.time': -1,
                    'updates.years.year': 1,
                    'updates.years.amounts.variantId': 1,
                },
                name: 'group_id_name_time_year_variant_id',
                unique: true,
                background: true,
            },
        ]),
        database.collection('variants').createIndexes([
            { key: { groupId: 1 }, name: 'group_id', background: true },
            { key: { variant: 1 }, name: 'variant', background: true },
            { key: { order: 1 }, name: 'order', background: true },
            { key: { groupId: 1, variant: 1 }, name: 'group_id_variant', unique: true, background: true },
        ]),
        database.collection('groups').createIndexes([
            { key: { group: 1 }, name: 'group', unique: true, background: true },
            { key: { order: 1 }, name: 'order', background: true },
            { key: { archivedAt: 1 }, name: 'archived_at', sparse: true, background: true },
        ]),
        database.collection('user_profiles').createIndexes([
            { key: { email: 1 }, name: 'email', unique: true, background: true },
            { key: { updatedAt: -1 }, name: 'updatedAt', background: true },
        ]),
        database.collection('sessions').createIndexes([
            { key: { tokenHash: 1 }, name: 'token_hash', unique: true, background: true },
            { key: { expiresAt: 1 }, name: 'expires_at', expireAfterSeconds: 0, background: true },
        ]),
        database
            .collection('recentChanges')
            .createIndexes([{ key: { expiresAt: 1 }, name: 'expires_at', expireAfterSeconds: 0, background: true }]),
    ]);
}

export const $clients = new Map<string, MongoClient>();
const connecting = new Map<string, Promise<MongoClient>>();

/**
 * Get a MongoDB client instance.
 *
 * @param uri The connection URI for the MongoDB server.
 * @returns A promise that resolves to the MongoDB client instance.
 */
export async function getClient(uri = process.env.DB ?? ''): Promise<MongoClient> {
    const cached = $clients.get(uri);
    if (cached) {
        return cached;
    }
    let pending = connecting.get(uri);
    if (!pending) {
        pending = MongoClient.connect(uri, {})
            .then((client) => {
                $clients.set(uri, client);
                return client;
            })
            .finally(() => connecting.delete(uri));
        connecting.set(uri, pending);
    }
    return pending;
}

export const $dbs = new Map<string, Db>();
const initializing = new Map<string, Promise<Db>>();
const explicitDatabases = new WeakMap<MongoClient, Map<string, Promise<Db>>>();

async function initializeDatabase(client: MongoClient, name: string): Promise<Db> {
    const database = client.db(name);
    if (process.env.NODE_ENV !== 'test') {
        await assertCatalogSchema(database);
    }
    await createMissingIndexes(database);
    return database;
}

/**
 * Get a MongoDB database instance.
 *
 * @param name The name of the database to connect to. If not provided, the default database name from the environment variable DB_NAME will be used.
 * @param client An optional MongoDB client instance. If not provided, a new client will be created.
 * @returns A promise that resolves to the MongoDB database instance.
 */
export async function db(name = process.env.DB_NAME ?? '', client?: MongoClient): Promise<Db> {
    if (client) {
        let databases = explicitDatabases.get(client);
        if (!databases) {
            databases = new Map();
            explicitDatabases.set(client, databases);
        }
        const clientDatabases = databases;
        let pending = clientDatabases.get(name);
        if (!pending) {
            pending = initializeDatabase(client, name).catch((error: unknown) => {
                clientDatabases.delete(name);
                throw error;
            });
            clientDatabases.set(name, pending);
        }
        return pending;
    }

    const cached = $dbs.get(name);
    if (cached) {
        return cached;
    }
    let pending = initializing.get(name);
    if (!pending) {
        pending = getClient()
            .then((defaultClient) => initializeDatabase(defaultClient, name))
            .then((database) => {
                $dbs.set(name, database);
                return database;
            })
            .finally(() => initializing.delete(name));
        initializing.set(name, pending);
    }
    return pending;
}

/**
 * Execute a function within a MongoDB transaction.
 *
 * @param fn The function to execute within the transaction. It receives a MongoDB session as an argument.
 * @param options An optional transaction options to customize the transaction behavior.
 * @param client An optional MongoDB client instance. If not provided, a new client will be created.
 * @returns A promise that resolves to true if the transaction was successful, false otherwise.
 */
export async function withinTransaction<T = boolean>(
    fn: (session: ClientSession) => Promise<T>,
    options?: TransactionOptions,
    client?: MongoClient
): Promise<T> {
    const session = (client ?? (await getClient())).startSession();
    try {
        session.startTransaction({
            readPreference: 'primary',
            readConcern: { level: 'local' },
            writeConcern: { w: 'majority' },
            ...options,
        });
        const result = await fn(session);
        if (result) {
            await session.commitTransaction();
        } else {
            await session.abortTransaction();
        }
        return result;
    } catch (e) {
        // Commit errors can leave the driver outside a transaction. Preserve the original
        // failure so callers can distinguish a rejected write from an ambiguous commit.
        await session.abortTransaction().catch(() => undefined);
        throw e;
    } finally {
        await session.endSession();
    }
}
