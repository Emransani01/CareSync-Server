import type { PublicUser } from "../auth/authService.js";
import type { UserRole } from "../models/shared/enums.js";

export interface AuthContext {
  userId: string;
  role: UserRole;
  user: PublicUser;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export {};
