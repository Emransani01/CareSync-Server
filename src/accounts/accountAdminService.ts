import { buildAuditSummary, redactAuditText } from "../audit/auditRedaction.js";
import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import { computeSkip } from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import {
  accountActionSchema,
  accountIdParamSchema,
  accountListQuerySchema,
  accountRoleUpdateSchema,
} from "../validation/account.schemas.js";
import {
  accountConflict,
  accountInvalidTransition,
  accountNotFound,
  accountOperatorProfileRequired,
  adminAccountProtected,
} from "./accountErrors.js";
import { toAccountDto, type AccountDto } from "./accountDtos.js";
import type {
  AccountAdminRepository,
  AccountRecord,
} from "./accountRepository.js";

export interface AccountAdminServiceDependencies {
  repository: AccountAdminRepository;
  now?: () => Date;
}

export interface AccountAdminActor {
  actorId: string;
  actorRole: "admin";
}

export interface AccountListResult {
  items: AccountDto[];
  pagination: PaginationMetadata;
}

function buildPagination(
  page: number,
  limit: number,
  totalItems: number,
): PaginationMetadata {
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);
  return {
    page,
    limit,
    totalItems,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
}

function reasonSuffix(reason: string | undefined): string {
  return reason !== undefined
    ? `; reason: ${redactAuditText(reason).slice(0, 500)}`
    : "";
}

export class AccountAdminService {
  private readonly repository: AccountAdminRepository;
  private readonly now: () => Date;

  constructor(dependencies: AccountAdminServiceDependencies) {
    this.repository = dependencies.repository;
    this.now = dependencies.now ?? (() => new Date());
  }

  private async loadAccount(rawUserId: unknown): Promise<AccountRecord> {
    const userId = parseWithZod(accountIdParamSchema, rawUserId).toLowerCase();
    const account = await this.repository.findAccountById(userId);
    if (!account) {
      throw accountNotFound();
    }
    return account;
  }

  private assertMutable(target: AccountRecord): void {
    if (target.role === "admin") {
      throw adminAccountProtected();
    }
  }

  async listAccounts(rawQuery: unknown): Promise<AccountListResult> {
    const query = parseWithZod(accountListQuerySchema, rawQuery ?? {});
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listAccounts({
      ...(query.role !== undefined ? { role: query.role } : {}),
      ...(query.status !== undefined ? { status: query.status } : {}),
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toAccountDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }

  async getAccount(rawUserId: unknown): Promise<AccountDto> {
    return toAccountDto(await this.loadAccount(rawUserId));
  }

  private async changeStatus(
    actor: AccountAdminActor,
    rawUserId: unknown,
    rawInput: unknown,
    nextStatus: "active" | "suspended",
  ): Promise<AccountDto> {
    const input = parseWithZod(accountActionSchema, rawInput ?? {});
    const target = await this.loadAccount(rawUserId);
    this.assertMutable(target);
    if (target.status === nextStatus) {
      throw accountInvalidTransition();
    }
    const now = this.now();
    const suspended = nextStatus === "suspended";
    const updated = await this.repository.updateAccountStatus({
      userId: target.id,
      expectedStatus: target.status,
      nextStatus,
      ...(suspended ? { revokeSessionsAt: now } : {}),
      audit: {
        actorType: "user",
        actorId: actor.actorId,
        actorRole: actor.actorRole,
        action: suspended ? "account.suspended" : "account.reactivated",
        entityType: "User",
        entityId: target.id,
        redactedSummary: `${suspended ? "Account suspended" : "Account reactivated"}${reasonSuffix(input.reason)}`,
      },
    });
    if (!updated) {
      throw accountConflict();
    }
    return toAccountDto(updated);
  }

  async suspendAccount(
    actor: AccountAdminActor,
    rawUserId: unknown,
    rawInput: unknown,
  ): Promise<AccountDto> {
    return this.changeStatus(actor, rawUserId, rawInput, "suspended");
  }

  async reactivateAccount(
    actor: AccountAdminActor,
    rawUserId: unknown,
    rawInput: unknown,
  ): Promise<AccountDto> {
    return this.changeStatus(actor, rawUserId, rawInput, "active");
  }

  async changeRole(
    actor: AccountAdminActor,
    rawUserId: unknown,
    rawInput: unknown,
  ): Promise<AccountDto> {
    const input = parseWithZod(accountRoleUpdateSchema, rawInput ?? {});
    const target = await this.loadAccount(rawUserId);
    this.assertMutable(target);
    if (target.role === input.role) {
      throw accountInvalidTransition();
    }
    if (
      input.role === "operator" &&
      !(await this.repository.hasOperatorProfile(target.id))
    ) {
      throw accountOperatorProfileRequired();
    }
    const now = this.now();
    const updated = await this.repository.updateAccountRole({
      userId: target.id,
      expectedRole: target.role === "operator" ? "operator" : "patient",
      nextRole: input.role,
      revokeSessionsAt: now,
      audit: {
        actorType: "user",
        actorId: actor.actorId,
        actorRole: actor.actorRole,
        action: "account.role_changed",
        entityType: "User",
        entityId: target.id,
        redactedSummary: buildAuditSummary("Account role changed", {
          fromRole: target.role,
          toRole: input.role,
          ...(input.reason !== undefined
            ? { reason: redactAuditText(input.reason).slice(0, 500) }
            : {}),
        }),
      },
    });
    if (!updated) {
      throw accountConflict();
    }
    return toAccountDto(updated);
  }

  async revokeSessions(
    actor: AccountAdminActor,
    rawUserId: unknown,
    rawInput: unknown,
  ): Promise<{ account: AccountDto; revokedCount: number }> {
    const input = parseWithZod(accountActionSchema, rawInput ?? {});
    const target = await this.loadAccount(rawUserId);
    this.assertMutable(target);
    const now = this.now();
    const result = await this.repository.revokeSessions({
      userId: target.id,
      now,
      audit: {
        actorType: "user",
        actorId: actor.actorId,
        actorRole: actor.actorRole,
        action: "account.sessions_revoked",
        entityType: "User",
        entityId: target.id,
        redactedSummary: `Account refresh sessions revoked${reasonSuffix(input.reason)}`,
      },
    });
    if (!result) {
      throw accountNotFound();
    }
    return {
      account: toAccountDto(target),
      revokedCount: result.revokedCount,
    };
  }
}
