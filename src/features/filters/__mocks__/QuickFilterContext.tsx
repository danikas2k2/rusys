import { vi } from 'vitest';

import type React from 'react';

export const QuickFilterContextWrapper = vi.fn(({ children }: React.PropsWithChildren) => <>{children}</>);
