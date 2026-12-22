import type {
  AccountStatus,
  UserRole,
} from "../models/shared/enums.js";
import type { AuditLogInput } from "../operators/operatorRepository.js";

export interface AccountRecord {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  status: AccountStatus;
  emailVerified: boolean;
  googleLinked: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ListAccountsQuery {
  role?: UserRole;
  status?: AccountStatus;
  skip: number;
  limit: number;
}

export interface PaginatedAccounts {
  items: AccountRecord[];
  totalItems: number;
}

export interface UpdateAccountStatusCommand {
  userId: string;
  expectedStatus: AccountStatus;
  nextStatus: AccountStatus;
  revokeSessionsAt?: Date;
  audit: AuditLogInput;
}

export interface UpdateAccountRoleCommand {
  userId: string;
  expectedRole: "patient" | "operator";
  nextRole: "patient" | "operator";
  revokeSessionsAt: Date;
  audit: AuditLogInput;
}

export interface RevokeAccountSessionsCommand {
  userId: string;
  now: Date;
  audit: AuditLogInput;
}

export interface AccountAdminRepository {
  listAccounts(query: ListAccountsQuery): Promise<PaginatedAccounts>;
  findAccountById(userId: string): Promise<AccountRecord | null>;
  hasOperatorProfile(userId: string): Promise<boolean>;
  updateAccountStatus(
    command: UpdateAccountStatusCommand,
  ): Promise<AccountRecord | null>;
  updateAccountRole(
    command: UpdateAccountRoleCommand,
  ): Promise<AccountRecord | null>;
  revokeSessions(
    command: RevokeAccountSessionsCommand,
  ): Promise<{ revokedCount: number } | null>;
}
