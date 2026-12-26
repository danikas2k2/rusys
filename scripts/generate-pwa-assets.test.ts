import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import sharp from 'sharp';

import { generatePwaAssets } from './generate-pwa-assets';

describe('generatePwaAssets', () => {
    it('generates transparent icons and matching launch images for both orientations and themes', async ({
        onTestFinished,
    }) => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rusys-pwa-'));
        onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
        const assets = path.join(root, 'public/assets');
        await fs.mkdir(assets, { recursive: true });
        await fs.mkdir(path.join(root, 'src/app'), { recursive: true });
        await expect(generatePwaAssets(root)).rejects.toMatchObject({ code: 'ENOENT' });
        await fs.writeFile(
            path.join(assets, 'logo.svg'),
            '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="red"/></svg>'
        );
        await generatePwaAssets(root, [[120, 240, 3]]);
        const metadata = JSON.parse(await fs.readFile(path.join(root, 'src/app/pwa-assets.json'), 'utf8')) as {
            splashScreens: { href: string; media: string }[];
        };
        expect(metadata.splashScreens).toHaveLength(4);
        for (const { href, media } of metadata.splashScreens) {
            const portrait = media.includes('(orientation: portrait)');
            const dark = media.includes('(prefers-color-scheme: dark)');
            const width = portrait ? 120 : 240;
            const height = portrait ? 240 : 120;
            expect(media).toContain(`(device-width: ${width / 3}px)`);
            const { data, info } = await sharp(path.join(root, 'public', href))
                .ensureAlpha()
                .raw()
                .toBuffer({ resolveWithObject: true });
            expect(info).toMatchObject({ width, height });
            expect(data.subarray(0, 4).toString('hex')).toBe(dark ? '1e1e2eff' : 'eff1f5ff');
            const center = 4 * ((width * height) / 2 + width / 2);
            expect(data.subarray(center, center + 4).toString('hex')).toBe('ff0000ff');
        }
        const tile = sharp(path.join(assets, 'mstile-icon-558-270.png'));
        await expect(tile.metadata()).resolves.toMatchObject({ width: 558, height: 270 });
        expect((await tile.extractChannel('alpha').raw().toBuffer())[0]).toBe(0);
    });
});
