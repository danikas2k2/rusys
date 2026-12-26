import type { Profile } from '~/store/profile/types';

// Keep the database session ID off profiles returned to clients.
export const sessionIds = new WeakMap<Profile, string>();
