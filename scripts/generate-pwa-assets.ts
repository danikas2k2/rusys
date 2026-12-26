import fs from 'node:fs/promises';
import path from 'node:path';

import sharp from 'sharp';

// Portrait dimensions in physical pixels and device pixel ratio.
const appleScreens = [
    [2064, 2752, 2],
    [2048, 2732, 2],
    [1668, 2420, 2],
    [1668, 2388, 2],
    [1668, 2224, 2],
    [1536, 2048, 2],
    [1640, 2360, 2],
    [1620, 2160, 2],
    [1488, 2266, 2],
    [1320, 2868, 3],
    [1206, 2622, 3],
    [1260, 2736, 3],
    [1290, 2796, 3],
    [1179, 2556, 3],
    [1170, 2532, 3],
    [1284, 2778, 3],
    [1080, 2340, 3],
    [1242, 2688, 3],
    [1125, 2436, 3],
    [828, 1792, 2],
    [1242, 2208, 3],
    [750, 1334, 2],
    [640, 1136, 2],
] as const;

const icons = [
    ['favicon-196.png', 196, 196],
    ['apple-icon-180.png', 180, 180],
    ['manifest-icon-192.maskable.png', 192, 192],
    ['manifest-icon-512.maskable.png', 512, 512],
    ['mstile-icon-128.png', 128, 128],
    ['mstile-icon-270.png', 270, 270],
    ['mstile-icon-558.png', 558, 558],
    ['mstile-icon-558-270.png', 558, 270],
] as const;

export async function generatePwaAssets(
    root: string,
    screens: readonly (readonly [number, number, number])[] = appleScreens
) {
    const assets = path.join(root, 'public/assets');
    const logo = await fs.readFile(path.join(assets, 'logo.svg'));
    async function render(filename: string, width: number, height: number, size: number, background: string) {
        const input = await sharp(logo, { density: 144 }).resize(size, size).png().toBuffer();
        await sharp({ create: { width, height, channels: 4, background } })
            .composite([{ input }])
            .png({ adaptiveFiltering: true, compressionLevel: 9, effort: 10 })
            .toFile(path.join(assets, filename));
    }

    for (const [filename, width, height] of icons) {
        // CSS percentage padding uses the width on all sides, including the wide tile.
        const padding = Math.round(width * 0.01);
        await render(filename, width, height, Math.min(width, height) - 2 * padding, 'transparent');
    }

    const splashScreens = [];
    for (const [short, long, scale] of screens) {
        for (const dark of [false, true]) {
            const prefix = dark ? 'apple-splash-dark' : 'apple-splash';
            const scheme = dark ? '(prefers-color-scheme: dark) and ' : '';
            for (const [orientation, width, height] of [
                ['portrait', short, long],
                ['landscape', long, short],
            ] as const) {
                const filename = `${prefix}-${width}-${height}.png`;
                await render(filename, width, height, Math.round(short * 0.4), dark ? '#1e1e2e' : '#eff1f5');
                splashScreens.push({
                    href: `/assets/${filename}`,
                    media: `${scheme}(device-width: ${width / scale}px) and (device-height: ${height / scale}px) and (-webkit-device-pixel-ratio: ${scale}) and (orientation: ${orientation})`,
                });
            }
        }
    }
    const metadata = {
        links: [
            { href: '/assets/favicon-196.png', rel: 'icon', sizes: '196x196', type: 'image/png' },
            { href: '/assets/apple-icon-180.png', rel: 'apple-touch-icon', sizes: null, type: null },
        ],
        metas: [
            { content: '/assets/mstile-icon-128.png', name: 'msapplication-square70x70logo' },
            { content: '/assets/mstile-icon-270.png', name: 'msapplication-square150x150logo' },
            { content: '/assets/mstile-icon-558.png', name: 'msapplication-square310x310logo' },
            { content: '/assets/mstile-icon-558-270.png', name: 'msapplication-wide310x150logo' },
            { content: 'yes', name: 'apple-mobile-web-app-capable' },
        ],
        splashScreens,
    };
    await fs.writeFile(path.join(root, 'src/app/pwa-assets.json'), `${JSON.stringify(metadata, null, 2)}\n`);
}
