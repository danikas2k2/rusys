import { renderFixtureApp } from '@tests/browser/app';
import { layoutCleanup } from '@tests/browser/layout';
import { describe, expect, test, vi } from 'vitest';

import { page } from 'vitest/browser';

describe('mobile amount variants', { tags: ['component'] }, () => {
    layoutCleanup();

    test('opens above the footer and filters a long list by typed text', async ({ onTestFinished }) => {
        const viewport = Object.assign(new EventTarget(), {
            height: window.innerHeight,
            width: window.innerWidth,
            offsetTop: 0,
            offsetLeft: 0,
            scale: 1,
        });
        vi.stubGlobal('visualViewport', viewport);
        onTestFinished(() => {
            vi.unstubAllGlobals();
        });
        await renderFixtureApp('/', 'consumed-recycled', (data) => ({
            ...data,
            variants: [
                ...data.variants!,
                ...Array.from({ length: 20 }, (_, index) => ({
                    group: 'Uogienės',
                    variant: `Butelis ${index}`,
                    order: index + 10,
                })),
            ],
        }));
        await page.getByText('Avietės', { exact: true }).click();
        const input = page.getByPlaceholder('Pasirinkite variantą');
        await input.click();
        const list = page.getByRole('listbox');
        await expect.element(list).toBeVisible();
        const bounds = list.element().getBoundingClientRect();
        expect(Math.abs(bounds.height - window.innerHeight * 0.75)).toBeLessThan(1);
        expect(bounds.top).toBeGreaterThanOrEqual(0);
        expect(bounds.bottom).toBeLessThanOrEqual(input.element().getBoundingClientRect().top);

        viewport.height = 360;
        viewport.dispatchEvent(new Event('resize'));
        // The modal and its floating list can reposition in different frames.
        await vi.waitFor(() => {
            const field = input.element().getBoundingClientRect();
            const resized = list.element().getBoundingClientRect();
            expect(field.bottom).toBeLessThanOrEqual(viewport.height);
            expect(resized.top).toBeGreaterThanOrEqual(0);
            expect(resized.height).toBeGreaterThan(80);
            expect(resized.bottom).toBeLessThanOrEqual(field.top);
        });

        await input.fill('butelis 17');
        await expect.element(list.getByRole('option', { name: /Butelis 17/ })).toBeVisible();
        const create = list.getByRole('option', { name: /Naujas variantas/ });
        await expect.element(create).toBeVisible();
        expect(list.getByRole('option').all()).toHaveLength(2);
        expect(getComputedStyle(create.element()).borderTopWidth).toBe('1px');

        await input.fill('nerastas');
        await expect.element(create).toBeVisible();
        expect(list.getByRole('option').all()).toHaveLength(1);
        expect(getComputedStyle(create.element()).borderTopWidth).toBe('0px');
        await create.click();
        const form = page.getByRole('dialog', { name: 'Pridėti naują variantą' });
        await expect.element(form.getByRole('textbox', { name: 'Variantas' })).toHaveValue('nerastas');
        await form.getByRole('button', { name: 'Atšaukti' }).click();
        await expect.element(form).not.toBeInTheDocument();
        await expect.element(input).toHaveValue('nerastas');
        await expect.element(create).toBeVisible();
        expect(list.getByRole('option').all()).toHaveLength(1);
        await input.fill('butelis 12');
        await list.getByRole('option', { name: /Butelis 12/ }).click();
        await expect.element(input).toHaveValue('');
    });

    test.each([
        ['0,75L', '0.75', 'l'],
        ['500ml', '0.5', 'l'],
        ['250 g', '0.25', 'kg'],
    ])('prefills the quantity and unit from %s', async (search, count, units) => {
        await renderFixtureApp('/', 'consumed-recycled');
        await page.getByText('Avietės', { exact: true }).click();
        await page.getByPlaceholder('Pasirinkite variantą').fill(search);
        await page.getByRole('option', { name: /Naujas variantas/ }).click();
        const form = page.getByRole('dialog', { name: 'Pridėti naują variantą' });
        await expect.element(form.getByRole('textbox', { name: 'Variantas' })).toHaveValue('');
        await expect.element(form.getByRole('textbox', { name: 'Kiekis' })).toHaveValue(count);
        const unitInput = form.getByRole('combobox', { name: 'Vienetai' });
        await expect.element(unitInput).toHaveValue(units);
        await unitInput.click();
        await unitInput.fill('');
        const options = page.getByRole('option');
        await expect.element(page.getByRole('option', { name: 'kg' })).toBeVisible();
        expect(options.elements().map((option) => option.textContent)).toStrictEqual(['vnt', 'l', 'kg']);
    });
});
