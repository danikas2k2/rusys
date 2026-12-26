import path from 'node:path';

import { generatePwaAssets } from './generate-pwa-assets';

void generatePwaAssets(path.resolve(import.meta.dirname, '..')).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
});
