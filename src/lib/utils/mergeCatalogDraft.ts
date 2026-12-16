/** Apply only fields edited locally over the latest server values. */
export function mergeCatalogDraft<T extends object>(latest: T, draft: T, isDirty: (key: keyof T) => boolean): T {
    const values = { ...latest };
    for (const key of Object.keys(draft) as (keyof T)[]) {
        if (isDirty(key)) {
            values[key] = draft[key];
        }
    }
    return values;
}
