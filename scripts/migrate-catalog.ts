import { MongoClient } from 'mongodb';

import { assertCatalogSchema, catalogSchemaStatus, migrateCatalog } from '../src/server/catalogMigration';

async function main(): Promise<void> {
    const command = process.argv[2];
    if (command !== 'check' && command !== 'apply') {
        throw new Error('Usage: migrate-catalog check|apply');
    }
    const { DB: uri, DB_NAME: databaseName } = process.env;
    if (!uri) {
        throw new Error('Catalog database configuration is required');
    }

    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
    try {
        await client.connect();
        const database = client.db(databaseName || undefined);
        if (command === 'check') {
            process.stdout.write(`${await catalogSchemaStatus(database)}\n`);
        } else {
            await migrateCatalog(database);
            await assertCatalogSchema(database);
        }
    } finally {
        await client.close();
    }
}

void main().catch(() => {
    // MongoDB errors can include customer database values and connection details.
    process.stderr.write('Catalog schema operation failed.\n');
    process.exitCode = 1;
});
