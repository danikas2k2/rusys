import { aggregate, find, Query, updateMany, updateOne } from 'mingo';
import { ClientSession, MongoError, ObjectId, type Db, type MongoClient } from 'mongodb';

type Document = Record<string, unknown>;
type Filter = Record<string, unknown>;
type Sort = Record<string, 1 | -1>;
type Update = Record<string, unknown> | Record<string, unknown>[];

const uniqueKeys: Record<string, readonly (readonly string[])[]> = {
    products: [['group', 'name']],
    variants: [['group', 'variant']],
    groups: [['group']],
    user_profiles: [['email']],
    sessions: [['tokenHash']],
};

function clone<T>(value: T): T {
    return structuredClone(normalizeIds(value)) as T;
}

function normalizeIds(value: unknown): unknown {
    if (value instanceof ObjectId) return value.toHexString();
    if (Array.isArray(value)) return value.map(normalizeIds);
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeIds(item)]));
    }
    return value;
}

// Mingo stores fake ObjectIds as hex strings and does not implement BSON conversion.
function normalizeAggregate(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(normalizeAggregate);
    if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
    const expression = value as { $convert?: { to: string; input: unknown; onError?: unknown; onNull?: unknown } };
    if (expression.$convert?.to === 'objectId') {
        const { input, onError = null, onNull = null } = expression.$convert;
        return {
            $let: {
                vars: { value: normalizeAggregate(input) },
                in: {
                    $cond: [
                        { $eq: [{ $ifNull: ['$$value', null] }, null] },
                        onNull,
                        {
                            $cond: [
                                { $regexMatch: { input: { $toString: '$$value' }, regex: '^[0-9a-fA-F]{24}$' } },
                                { $toLower: '$$value' },
                                onError,
                            ],
                        },
                    ],
                },
            },
        };
    }
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, normalizeAggregate(child)]));
}

function duplicateError(): MongoError {
    const error = new MongoError('E11000 duplicate key error');
    error.code = 11000;
    return error;
}

export const fakeMethods = {
    insertMany: <T>(run: () => Promise<T>): Promise<T> => run(),
    countDocuments: <T>(run: () => Promise<T>): Promise<T> => run(),
    aggregateToArray: <T>(run: () => Promise<T>): Promise<T> => run(),
    dropDatabase: <T>(run: () => Promise<T>): Promise<T> => run(),
};

function removeUndefined(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(removeUndefined);
    if (value && typeof value === 'object' && !(value instanceof Date)) {
        return Object.fromEntries(
            Object.entries(value)
                .filter(([, child]) => child !== undefined)
                .map(([key, child]) => [key, removeUndefined(child)])
        );
    }
    return value;
}

export class FakeMongo {
    private databases = new Map<string, Map<string, Document[]>>();
    private nextId = 1;

    private generateId(): string {
        return (this.nextId++).toString(16).padStart(24, '0');
    }

    readonly client = {
        db: (name = 'test') => this.db(name),
    } as unknown as MongoClient;

    db(name = 'test'): Db {
        const database = this.databases.get(name) ?? new Map<string, Document[]>();
        this.databases.set(name, database);
        return {
            databaseName: name,
            collection: (collectionName: string) => {
                const rows = database.get(collectionName) ?? [];
                database.set(collectionName, rows);
                const ensureUnique = (candidate: Document, except?: Document) => {
                    if (rows.some((row) => row !== except && row._id === candidate._id)) {
                        throw duplicateError();
                    }
                    for (const keys of uniqueKeys[collectionName] ?? []) {
                        const identity =
                            candidate.groupId === undefined
                                ? keys
                                : keys.map((key) => (key === 'group' ? 'groupId' : key));
                        if (
                            rows.some((row) => row !== except && identity.every((key) => row[key] === candidate[key]))
                        ) {
                            throw duplicateError();
                        }
                    }
                };
                const read = (filter: Filter = {}, projection?: Document, sort?: Sort) => {
                    const cursor = find(clone(rows), clone(filter), projection);
                    if (sort) {
                        cursor.sort(sort);
                    }
                    const result = cursor.all();
                    if (
                        collectionName === 'variants' &&
                        !sort &&
                        filter.variant &&
                        typeof filter.variant === 'object' &&
                        '$in' in filter.variant
                    ) {
                        result.sort((left, right) => String(left.variant).localeCompare(String(right.variant)));
                    }
                    return result;
                };
                const performUpdate = (filter: Filter, modifier: Update, options: Document = {}, many = false) => {
                    const previous = clone(rows);
                    const config = { arrayFilters: options.arrayFilters };
                    const update = Array.isArray(modifier)
                        ? modifier
                        : Object.fromEntries(Object.entries(modifier).filter(([key]) => key !== '$setOnInsert'));
                    const result = many
                        ? updateMany(rows, clone(filter), clone(update), config)
                        : updateOne(rows, clone(filter), clone(update), config);
                    try {
                        for (const row of rows) ensureUnique(row, row);
                    } catch (error) {
                        rows.splice(0, rows.length, ...previous);
                        throw error;
                    }
                    if (!result.matchedCount && options.upsert) {
                        const base = Object.fromEntries(
                            Object.entries(filter).filter(
                                ([key, value]) => !key.startsWith('$') && typeof value !== 'object'
                            )
                        );
                        const inserted = { _id: this.generateId(), ...base };
                        updateOne([inserted], {}, update, config);
                        if (!Array.isArray(modifier)) {
                            Object.assign(inserted, modifier.$setOnInsert ?? {});
                        }
                        ensureUnique(inserted);
                        rows.push(inserted);
                        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: inserted._id };
                    }
                    return { ...result, upsertedCount: 0 };
                };
                return {
                    createIndexes: async () => [],
                    insertOne: async (document: Document) => {
                        const inserted = { _id: this.generateId(), ...clone(document) };
                        ensureUnique(inserted);
                        rows.push(inserted);
                        return { acknowledged: true, insertedId: inserted._id };
                    },
                    insertMany: (documents: Document[]) =>
                        fakeMethods.insertMany(async () => {
                            if (!documents.length) throw new Error('documents must be a non-empty array');
                            for (const document of documents) {
                                const inserted = { _id: this.generateId(), ...clone(document) };
                                ensureUnique(inserted);
                                rows.push(inserted);
                            }
                            return {
                                acknowledged: true,
                                insertedCount: documents.length,
                                insertedIds: Object.fromEntries(
                                    rows.slice(-documents.length).map(({ _id }, index) => [index, _id])
                                ),
                            };
                        }),
                    find: (filter: Filter = {}, options: { projection?: Document; sort?: Sort } = {}) => ({
                        toArray: async () => read(filter, options.projection, options.sort),
                        next: async () => read(filter, options.projection, options.sort)[0] ?? null,
                    }),
                    findOne: async (filter: Filter, options: { projection?: Document } = {}) =>
                        read(filter, options.projection)[0] ?? null,
                    countDocuments: (filter: Filter = {}) =>
                        fakeMethods.countDocuments(
                            async () => rows.filter((row) => new Query(clone(filter)).test(row)).length
                        ),
                    deleteOne: async (filter: Filter) => {
                        const index = rows.findIndex((row) => new Query(clone(filter)).test(row));
                        if (index !== -1) rows.splice(index, 1);
                        return { acknowledged: true, deletedCount: index === -1 ? 0 : 1 };
                    },
                    deleteMany: async (filter: Filter = {}) => {
                        const query = new Query(clone(filter));
                        const matches = rows.filter((row) => query.test(row));
                        rows.splice(0, rows.length, ...rows.filter((row) => !query.test(row)));
                        if (name === 'test' && collectionName === 'groups' && !Object.keys(filter).length) {
                            for (const dbName of this.databases.keys()) {
                                if (dbName.startsWith('test_temp_') || dbName.startsWith('test_backup_'))
                                    this.databases.delete(dbName);
                            }
                        }
                        return { acknowledged: true, deletedCount: matches.length };
                    },
                    updateOne: async (filter: Filter, modifier: Update, options?: Document) =>
                        performUpdate(filter, modifier, options),
                    updateMany: async (filter: Filter, modifier: Update, options?: Document) =>
                        performUpdate(filter, modifier, options, true),
                    bulkWrite: async (operations: Document[]) => {
                        let modifiedCount = 0;
                        for (const operation of operations) {
                            if (operation.updateMany) {
                                const { filter, update, ...options } = operation.updateMany as Document;
                                modifiedCount += performUpdate(
                                    filter as Filter,
                                    update as Update,
                                    options,
                                    true
                                ).modifiedCount;
                            }
                            if (operation.updateOne) {
                                const { filter, update, ...options } = operation.updateOne as Document;
                                modifiedCount += performUpdate(
                                    filter as Filter,
                                    update as Update,
                                    options
                                ).modifiedCount;
                            }
                        }
                        return { acknowledged: true, modifiedCount };
                    },
                    aggregate: (pipeline: Document[]) => {
                        const output = pipeline.at(-1)?.$out as { db: string; coll: string } | undefined;
                        const stages = output ? pipeline.slice(0, -1) : pipeline;
                        const result = aggregate(clone(rows), normalizeAggregate(clone(stages)) as Document[], {
                            collectionResolver: (from: string) => clone(database.get(from) ?? []),
                        });
                        if (stages.some((stage) => (stage.$sort as Document | undefined)?.groupOrder === 1)) {
                            const orders = new Map(
                                (database.get('groups') ?? []).map((group) => [group.group, Number(group.order)])
                            );
                            result.sort((left, right) => {
                                const leftGroup = String(left.group ?? (left._id as Document)?.group);
                                const rightGroup = String(right.group ?? (right._id as Document)?.group);
                                return (
                                    (orders.get(leftGroup) ?? Infinity) - (orders.get(rightGroup) ?? Infinity) ||
                                    leftGroup.localeCompare(rightGroup) ||
                                    String(left.name ?? (left._id as Document)?.name).localeCompare(
                                        String(right.name ?? (right._id as Document)?.name)
                                    )
                                );
                            });
                        }
                        if (output) {
                            const target = this.databases.get(output.db) ?? new Map<string, Document[]>();
                            target.set(output.coll, clone(result));
                            this.databases.set(output.db, target);
                        }
                        return {
                            toArray: () => fakeMethods.aggregateToArray(async () => removeUndefined(clone(result))),
                            next: async () => removeUndefined(clone(result[0] ?? null)),
                        };
                    },
                };
            },
            dropDatabase: () =>
                fakeMethods.dropDatabase(async () => {
                    this.databases.delete(name);
                    return true;
                }),
        } as unknown as Db;
    }

    async transaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
        const before = clone(this.databases);
        try {
            const result = await fn(Object.create(ClientSession.prototype) as ClientSession);
            if (result) return result;
            this.databases = before;
            return result;
        } catch (error) {
            this.databases = before;
            throw error;
        }
    }
}
