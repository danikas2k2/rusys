import { expect, test } from '@tests/fixtures/test';

import type { Group } from '~/schema';

test.describe('categories', { tag: '@critical' }, () => {
    test('synchronizes two sessions while preserving a draft', async ({ page, browser, baseURL, db }) => {
        const second = await browser.newContext({ baseURL, locale: 'lt-LT', reducedMotion: 'reduce' });
        try {
            const remote = await second.newPage();
            for (const client of [page, remote]) {
                await client.addInitScript(() => {
                    window.EventSource = class extends window.EventSource {
                        constructor(url: string | URL, options?: EventSourceInit) {
                            super(url, options);
                            if (new URL(url, location.href).pathname === '/api/catalog/events') {
                                this.addEventListener('ready', () => {
                                    document.documentElement.dataset.catalogStreamReady = 'true';
                                });
                            }
                        }
                    };
                });
            }
            await Promise.all([page.goto('/categories'), remote.goto('/categories')]);
            await Promise.all(
                [page, remote].map((client) =>
                    expect(client.locator('html')).toHaveAttribute('data-catalog-stream-ready', 'true', {
                        timeout: 15_000,
                    })
                )
            );
            await page.getByRole('row', { name: /Uogienės/ }).click();
            const draft = page.getByRole('dialog', { name: 'Taisyti kategoriją' });
            const draftName = draft.getByRole('textbox', { name: 'Kategorija' });
            await draftName.fill('Miško uogienės');

            await remote.getByRole('row', { name: /Uogienės/ }).click();
            const remoteEdit = remote.getByRole('dialog', { name: 'Taisyti kategoriją' });
            const review = remoteEdit.getByRole('checkbox').last();
            const originalReview = await review.isChecked();
            await review.click();
            await remoteEdit.getByRole('button', { name: 'Naujinti' }).click();
            await expect(remoteEdit).toHaveCount(0);

            await expect(page.getByRole('status').filter({ hasText: 'Atnaujino kategoriją „Uogienės“' })).toBeVisible();
            await expect(draftName).toHaveValue('Miško uogienės');
            await expect(draft.getByRole('button', { name: 'Naujinti' })).toBeDisabled();
            await draft.getByRole('button', { name: 'Palikti mano pakeitimus' }).click();
            await expect(draft.getByRole('checkbox').last()).toBeChecked({ checked: !originalReview });
            await draft.getByRole('button', { name: 'Naujinti' }).click();

            await expect(remote.getByRole('row', { name: /Miško uogienės/ })).toBeVisible();
            await expect(
                remote.getByRole('status').filter({
                    hasText: 'Pervadino kategoriją „Uogienės“ į „Miško uogienės“',
                })
            ).toBeVisible();
            expect(await db.collection<Group>('groups').findOne({ group: 'Miško uogienės' })).toMatchObject({
                review: !originalReview,
            });
        } finally {
            await second.close();
        }
    });

    test('keeps an edited category after a failed save and succeeds on retry', async ({ page, db }) => {
        await page.goto('/categories');
        await page.getByRole('row', { name: /Uogienės/ }).click();
        const dialog = page.getByRole('dialog', { name: 'Taisyti kategoriją' });
        const name = dialog.getByRole('textbox', { name: 'Kategorija' });
        await name.fill('Uogų uogienės');

        let fail = true;
        await page.route('**/categories', async (route) => {
            if (route.request().method() === 'POST' && route.request().headers()['next-action'] && fail) {
                fail = false;
                await route.fulfill({
                    status: 503,
                    body: 'temporarily unavailable',
                });
            } else {
                await route.continue();
            }
        });

        await dialog.getByRole('button', { name: 'Naujinti' }).click();
        await expect(dialog).toBeVisible();
        await expect(name).toHaveValue('Uogų uogienės');
        await expect.poll(() => fail).toBe(false);
        expect(await db.collection<Group>('groups').countDocuments({ group: 'Uogienės' })).toBe(1);
        expect(await db.collection<Group>('groups').countDocuments({ group: 'Uogų uogienės' })).toBe(0);

        await expect(dialog.getByRole('button', { name: 'Naujinti' })).toBeEnabled();
        await dialog.getByRole('button', { name: 'Naujinti' }).click();
        await expect(dialog).toHaveCount(0);
        await page.reload();
        await expect(page.getByRole('row', { name: /Uogų uogienės/ })).toBeVisible();
        expect(await db.collection<Group>('groups').countDocuments({ group: 'Uogų uogienės' })).toBe(1);
    });

    test('reorders categories and requires confirmation before archiving', async ({ page, db }) => {
        await page.goto('/categories');
        const handle = page.getByRole('row', { name: /Uogienės/ }).locator('[data-drag-handle]');
        const target = page.getByRole('row', { name: /Daržovės/ });
        await handle.dragTo(target, { steps: 10 });
        await expect
            .poll(async () => (await db.collection<Group>('groups').findOne({ group: 'Uogienės' }))?.order)
            .toBe(1);
        await page.reload();
        const rows = page.locator('[data-table="groups"] tbody tr');
        await expect(rows.first()).toContainText('Daržovės');

        await test.step('requires confirmation before archiving a category', async () => {
            await page.getByRole('row', { name: /Daržovės/ }).click();
            const dialog = page.getByRole('dialog', { name: 'Taisyti kategoriją' });
            await dialog.getByRole('button', { name: 'Šalinti' }).click();
            const confirmation = page.getByRole('dialog', { name: 'Ar tikrai norite pašalinti?' });
            await expect(confirmation).toBeVisible();
            await confirmation.getByRole('button', { name: 'Atšaukti' }).click();
            await expect(page.getByRole('row', { name: /Daržovės/ })).toBeVisible();
            expect(
                await db
                    .collection<Group>('groups')
                    .countDocuments({ group: 'Daržovės', archivedAt: { $exists: false } })
            ).toBe(1);

            await dialog.getByRole('button', { name: 'Šalinti' }).click();
            await confirmation.getByRole('button', { name: 'Šalinti' }).click();
            await expect(page.getByRole('row', { name: /Daržovės/ })).toHaveCount(0);
            expect((await db.collection<Group>('groups').findOne({ group: 'Daržovės' }))?.archivedAt).toBeDefined();
        });
    });
});
