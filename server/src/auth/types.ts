// The wire snapshot shape is owned by `@shared/contracts` (single source of
// truth): the server mints it, the client adopts it, and two definitions of
// one mapping are how the copies drift. Re-exported here for the existing
// server-internal importers of `./types`.
export type { AuthProvider, IdentitySnapshot } from '@shared/contracts';
import type { IdentitySnapshot } from '@shared/contracts';

export interface RequestAuthContext {
  authState: 'guest' | 'authenticated';
  sessionId: string | null;
  identitySnapshot: IdentitySnapshot;
  gameApiJwt: string;
}

declare global {
  namespace Express {
    interface Request {
      authContext?: RequestAuthContext;
    }
  }
}
