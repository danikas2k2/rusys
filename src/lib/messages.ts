import type { AppLocale } from '~/lib/locale';
import translations from '~/lib/translations.json';

const dictionary = translations as Record<string, Record<string, string>>;
const entries = Object.entries(dictionary);
const labelIds = new Map(entries.map(([label], index) => [label, String(index)]));

export function labelId(label: string): string | undefined {
    return labelIds.get(label);
}

export function messagesForLocale(locale: AppLocale) {
    return {
        labels: Object.fromEntries(
            entries.map(([label, values], index) => [
                String(index),
                locale === 'lt-LT' ? (values['lt-LT'] ?? label) : label,
            ])
        ),
        shell: {
            switchToEnglish:
                locale === 'lt-LT'
                    ? (dictionary['Switch to English']?.['lt-LT'] ?? 'Switch to English')
                    : 'Switch to English',
            switchToLithuanian:
                locale === 'lt-LT'
                    ? (dictionary['Switch to Lithuanian']?.['lt-LT'] ?? 'Switch to Lithuanian')
                    : 'Switch to Lithuanian',
        },
        catalogChanges:
            locale === 'lt-LT'
                ? {
                      'category-updated': 'Atnaujino kategoriją „{name}“',
                      'category-renamed': 'Pervadino kategoriją „{name}“ į „{target}“',
                      'variant-added': 'Pridėjo variantą „{name}“',
                      'variant-updated': 'Atnaujino variantą „{name}“',
                      'variant-renamed': 'Pervadino variantą „{name}“ į „{target}“',
                      'product-updated': 'Atnaujino produktą „{name}“',
                      'stock-updated': 'Atnaujino „{name}“ atsargas',
                      'stock-consumed': 'Suvartojo {year} „{name}“: {amount, number} vnt. ({variant})',
                      'catalog-updated': 'Atnaujino katalogą',
                      'catalog-imported': 'Importavo katalogą',
                  }
                : {
                      'category-updated': 'Updated category “{name}”',
                      'category-renamed': 'Renamed category “{name}” to “{target}”',
                      'variant-added': 'Added variant “{name}”',
                      'variant-updated': 'Updated variant “{name}”',
                      'variant-renamed': 'Renamed variant “{name}” to “{target}”',
                      'product-updated': 'Updated product “{name}”',
                      'stock-updated': 'Updated stock for “{name}”',
                      'stock-consumed': 'Consumed {year} “{name}”: {amount, number} pcs. ({variant})',
                      'catalog-updated': 'Updated the catalog',
                      'catalog-imported': 'Imported the catalog',
                  },
    };
}
