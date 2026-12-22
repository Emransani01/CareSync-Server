import type {
  AccountAdminRepository,
  AccountRecord,
  ListAccountsQuery,
  PaginatedAccounts,
  RevokeAccountSessionsCommand,
  UpdateAccountRoleCommand,
  UpdateAccountStatusCommand,
} from "../../src/accounts/accountRepository.js";
import type { AuditLogInput } from "../../src/operators/operatorRepository.js";
import type { AuditLogRepository } from "../../src/audit/auditRepository.js";
import type { AuthUserRecord } from "../../src/auth/authRepository.js";
import type { InMemoryAuthRepository } from "./inMemoryAuthRepository.js";

function toAccountRecord(user: AuthUserRecord): AccountRecord {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    emailVerified: user.emailVerified,
    googleLinked: user.googleId !== undefined,
    createdAt: new Date(user.createdAt),
    updatedAt: new Date(user.updatedAt),
  };
}

/**
 * In-memory account lifecycle repository sharing user/session state with
 * `InMemoryAuthRepository` and audit records with `InMemoryAuditLogRepository`.
 * Audit append failure is checked before mutation to mirror a rolled-back
 * transaction.
 */
export class InMemoryAccountAdminRepository
  implements AccountAdminRepository
{
  private readonly authRepository: InMemoryAuthRepository;
  private readonly auditRepository: AuditLogRepository;
  private readonly now: () => Date;
  public failNextAuditAppend = false;

  constructor(
    authRepository: InMemoryAuthRepository,
    auditRepository: AuditLogRepository,
    now: () => Date = () => new Date(),
  ) {
    this.authRepository = authRepository;
    this.auditRepository = auditRepository;
    this.now = now;
  }

  private async appendAudit(audit: AuditLogInput): Promise<void> {
    if (this.failNextAuditAppend) {
      this.failNextAuditAppend = false;
      throw new Error("Synthetic account audit append failure.");
    }
    await this.auditRepository.append(audit);
  }

  async listAccounts(query: ListAccountsQuery): Promise<PaginatedAccounts> {
    const matching = this.authRepository
      .allUsers()
      .filter((user) => {
        if (query.role && user.role !== query.role) return false;
        if (query.status && user.status !== query.status) return false;
        return true;
      })
      .sort(
        (left, right) =>
          right.createdAt.getTime() - left.createdAt.getTime() ||
          (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
      );
    return {
      items: matching
        .slice(query.skip, query.skip + query.limit)
        .map(toAccountRecord),
      totalItems: matching.length,
    };
  }

  async findAccountById(userId: string): Promise<AccountRecord | null> {
    const user = this.authRepository.userById(userId);
    return user ? toAccountRecord(user) : null;
  }

  async hasOperatorProfile(userId: string): Promise<boolean> {
    return this.authRepository.operatorProfileFor(userId) !== undefined;
  }

  async updateAccountStatus(
    command: UpdateAccountStatusCommand,
  ): Promise<AccountRecord | null> {
    const user = this.authRepository.userById(command.userId);
    if (
      !user ||
      user.role === "admin" ||
      user.status !== command.expectedStatus
    ) {
      return null;
    }
    await this.appendAudit(command.audit);
    this.authRepository.setUserStatus(command.userId, command.nextStatus);
    if (command.revokeSessionsAt !== undefined) {
      this.authRepository.revokeSessionsForUser(
        command.userId,
        command.revokeSessionsAt,
      );
    }
    return this.findAccountById(command.userId);
  }

  async updateAccountRole(
    command: UpdateAccountRoleCommand,
  ): Promise<AccountRecord | null> {
    const user = this.authRepository.userById(command.userId);
    if (!user || user.role !== command.expectedRole) {
      return null;
    }
    await this.appendAudit(command.audit);
    this.authRepository.setUserRole(command.userId, command.nextRole);
    this.authRepository.revokeSessionsForUser(
      command.userId,
      command.revokeSessionsAt,
    );
    return this.findAccountById(command.userId);
  }

  async revokeSessions(
    command: RevokeAccountSessionsCommand,
  ): Promise<{ revokedCount: number } | null> {
    const user = this.authRepository.userById(command.userId);
    if (!user) {
      return null;
    }
    await this.appendAudit(command.audit);
    return {
      revokedCount: this.authRepository.revokeSessionsForUser(
        command.userId,
        command.now,
      ),
    };
  }
}
