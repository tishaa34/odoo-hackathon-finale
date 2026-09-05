import type { RoleName } from '@prisma/client';

declare global {
  namespace Express {
    /** Authenticated internal (staff) user. Never set for portal requests. */
    interface AuthContext {
      userId: string;
      email: string;
      role: RoleName;
      salesTeamId: string | null;
      permissions: string[];
    }

    /** Authenticated customer portal session. Never set for internal requests. */
    interface PortalContext {
      customerId: string;
      email: string;
    }

    interface Request {
      id?: string;
      auth?: AuthContext;
      portal?: PortalContext;
    }
  }
}

export {};
