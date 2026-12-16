import { noop } from 'lodash';
import type React from 'react';
import { createContext, use, useCallback, useMemo, useState } from 'react';

import type { Group } from '~/schema';

export const GroupFilterContext = createContext<[string, (v: string) => void]>(['', noop]);

export function GroupFilterWrapper({
    initialState = '',
    groups,
    children,
}: React.PropsWithChildren<{ initialState?: string; groups?: readonly Group[] }>) {
    const [selected, setSelected] = useState(() => {
        const id = groups?.find(({ group }) => group === initialState)?.id;
        return { name: initialState, id };
    });
    const select = useCallback(
        (name: string) => {
            const id = groups?.find(({ group }) => group === name)?.id;
            setSelected({ name, id });
        },
        [groups]
    );
    const state = selected.id ? (groups?.find(({ id }) => id === selected.id)?.group ?? selected.id) : selected.name;
    const value = useMemo((): [string, (v: string) => void] => [state, select], [state, select]);
    return <GroupFilterContext value={value}>{children}</GroupFilterContext>;
}

export const useGroupFilter = () => use(GroupFilterContext);
