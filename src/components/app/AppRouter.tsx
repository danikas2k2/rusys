import { usePathname } from 'next/navigation';
import type React from 'react';
import { use, useEffect, useRef } from 'react';

import { AmountViewWrapper } from '~/components/amounts/AmountViewContext';
import { InitialGroupContext } from '~/components/app/InitialGroupContext';
import { GroupFilterWrapper } from '~/features/filters/GroupFilterContext';
import { QuickFilterWrapper } from '~/features/filters/QuickFilterContext';
import { GroupsPage } from '~/features/groups/GroupsPage';
import { ProductsPage } from '~/features/products/ProductsPage';
import { VariantsPage } from '~/features/variants/VariantsPage';
import { Links } from '~/lib/links';
import { trackFaroEvent } from '~/lib/observability/faro';
import { useGroups } from '~/store/groups';

function QuickFilterLayout({ children }: React.PropsWithChildren) {
    return (
        <QuickFilterWrapper>
            <AmountViewWrapper>{children}</AmountViewWrapper>
        </QuickFilterWrapper>
    );
}

export function AppRouter() {
    const pathname = usePathname();
    const previousPage = useRef<string | undefined>(undefined);
    useEffect(() => {
        const page =
            pathname === Links.CATEGORIES
                ? 'categories'
                : pathname === Links.VARIANTS
                  ? 'variants'
                  : pathname === Links.PRODUCTS
                    ? 'products'
                    : undefined;
        if (page && page !== previousPage.current) {
            trackFaroEvent('navigation', { page });
        }
        previousPage.current = page;
    }, [pathname]);
    const groups = useGroups();
    const initialGroup = use(InitialGroupContext) ?? groups[0]?.group ?? '';
    if (pathname === Links.CATEGORIES) {
        return <GroupsPage />;
    }
    const page = pathname === Links.VARIANTS ? <VariantsPage /> : <ProductsPage />;

    return (
        <GroupFilterWrapper initialState={initialGroup} groups={groups}>
            <QuickFilterLayout>{page}</QuickFilterLayout>
        </GroupFilterWrapper>
    );
}
