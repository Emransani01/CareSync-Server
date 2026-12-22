import { parseWithZod } from "../utils/validation.js";
import type { VerificationStatus } from "../models/shared/enums.js";
import {
  accountActionSchema,
  operatorIdParamSchema,
  operatorListQuerySchema,
  verificationDecisionSchema,
  type AccountActionInput,
  type OperatorListQuery,
  type VerificationDecisionInput,
} from "../validation/operator.schemas.js";
import {
  buildOperatorPagination,
  toAuditHistoryItemDto,
  toOperatorAdminListItemDto,
  toOperatorAdminProfileDto,
  type AuditHistoryItemDto,
  type OperatorAdminListItemDto,
  type OperatorAdminListResult,
  type OperatorAdminProfileDto,
  type OperatorProfileView,
} from "./operatorDtos.js";
import {
  accountConflict,
  accountInvalidTransition,
  invalidReference,
  resourceNotFound,
  verificationConflict,
  verificationInvalidTransition,
} from "./operatorErrors.js";
import type {
  AuditLogInput,
  OperatorAccountRecord,
  OperatorRepository,
} from "./operatorRepository.js";
import type { VerificationDocumentRepository } from "../verification/verificationDocumentRepository.js";

export interface OperatorAdminActor {
  actorId: string;
  actorRole: "admin";
}

export interface OperatorAdminServiceDependencies {
  repository: OperatorRepository;
  verificationDocuments?: Pick<
    VerificationDocumentRepository,
    "findDocumentsByIds"
  >;
  now?: () => Date;
}

/**
 * Allowed verification transitions. There is no reset to `pending`: a
 * rejected operator can be verified after resubmission, and a verified
 * operator can be rejected if verification is revoked.
 */
export const ALLOWED_VERIFICATION_TRANSITIONS: Readonly<
  Record<VerificationStatus, readonly ("verified" | "rejected")[]>
> = Object.freeze({
  pending: ["verified", "rejected"],
  rejected: ["verified"],
  verified: ["rejected"],
});

export function isVerificationTransitionAllowed(
  from: VerificationStatus,
  to: "verified" | "rejected",
): boolean {
  return ALLOWED_VERIFICATION_TRANSITIONS[from].includes(to);
}

const AUDIT_ACTIONS = {
  verificationApproved: "operator.verification.approved",
  verificationRejected: "operator.verification.rejected",
  accountSuspended: "operator.account.suspended",
  accountReactivated: "operator.account.reactivated",
} as const;

export class OperatorAdminService {
  private readonly repository: OperatorRepository;
  private readonly verificationDocuments:
    | Pick<VerificationDocumentRepository, "findDocumentsByIds">
    | undefined;
  private readonly now: () => Date;

  constructor(dependencies: OperatorAdminServiceDependencies) {
    this.repository = dependencies.repository;
    this.verificationDocuments = dependencies.verificationDocuments;
    this.now = dependencies.now ?? (() => new Date());
  }

  private async loadView(operatorId: string): Promise<OperatorProfileView> {
    const [account, profile] = await Promise.all([
      this.repository.findAccountById(operatorId),
      this.repository.findProfileByUserId(operatorId),
    ]);

    if (!account || account.role !== "operator" || !profile) {
      throw resourceNotFound();
    }

    const [department, clinics] = await Promise.all([
      this.repository.findDepartmentById(profile.departmentId),
      this.repository.findClinicsByIds(profile.clinicIds),
    ]);

    return { account, profile, department, clinics };
  }

  private actorAudit(
    actor: OperatorAdminActor,
    input: Omit<AuditLogInput, "actorType" | "actorId" | "actorRole">,
  ): AuditLogInput {
    return {
      actorType: "user",
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      ...input,
    };
  }

  async listOperators(rawQuery: unknown): Promise<OperatorAdminListResult> {
    const query: OperatorListQuery = parseWithZod(
      operatorListQuerySchema,
      rawQuery,
    );
    const skip = (query.page - 1) * query.limit;
    const result = await this.repository.listOperators({
      ...(query.verificationStatus !== undefined
        ? { verificationStatus: query.verificationStatus }
        : {}),
      ...(query.accountStatus !== undefined
        ? { accountStatus: query.accountStatus }
        : {}),
      skip,
      limit: query.limit,
    });

    const items: OperatorAdminListItemDto[] =
      result.items.map(toOperatorAdminListItemDto);
    return {
      items,
      pagination: buildOperatorPagination(
        query.page,
        query.limit,
        result.totalItems,
      ),
    };
  }

  async getOperator(rawOperatorId: unknown): Promise<OperatorAdminProfileDto> {
    const operatorId = parseWithZod(operatorIdParamSchema, rawOperatorId);
    return toOperatorAdminProfileDto(
      await this.loadView(operatorId.toLowerCase()),
    );
  }

  async decideVerification(
    actor: OperatorAdminActor,
    rawOperatorId: unknown,
    rawInput: unknown,
  ): Promise<OperatorAdminProfileDto> {
    const operatorId = parseWithZod(
      operatorIdParamSchema,
      rawOperatorId,
    ).toLowerCase();
    const input: VerificationDecisionInput = parseWithZod(
      verificationDecisionSchema,
      rawInput,
    );

    const view = await this.loadView(operatorId);
    const currentStatus = view.profile.verificationStatus;
    if (!isVerificationTransitionAllowed(currentStatus, input.decision)) {
      throw verificationInvalidTransition();
    }

    const documentIds = (input.verificationDocumentIds ?? []).map((id) =>
      id.toLowerCase(),
    );
    if (documentIds.length > 0) {
      const documents = this.verificationDocuments
        ? await this.verificationDocuments.findDocumentsByIds(documentIds)
        : [];
      const byId = new Map(
        documents.map((document) => [document.id, document]),
      );
      const allValid =
        this.verificationDocuments !== undefined &&
        documentIds.every((id) => {
          const document = byId.get(id);
          return (
            document !== undefined &&
            document.operatorId === operatorId &&
            document.deletedAt === undefined
          );
        });
      if (!allValid) {
        throw invalidReference(
          "verificationDocumentIds",
          "Each verification document must exist, be active, and belong to this operator.",
        );
      }
    }

    const now = this.now();
    const summaryParts = [
      `Verification ${input.decision === "verified" ? "approved" : "rejected"}`,
    ];
    if (documentIds.length > 0) {
      summaryParts.push(`documents: ${documentIds.length}`);
    }
    if (input.reason !== undefined) {
      summaryParts.push(`reason: ${input.reason}`);
    }

    const updated = await this.repository.recordVerificationDecision({
      userId: operatorId,
      expectedStatus: currentStatus,
      nextStatus: input.decision,
      ...(input.decision === "verified"
        ? { verifiedAt: now, verifiedBy: actor.actorId }
        : {}),
      ...(documentIds.length > 0
        ? { verificationDocumentIds: documentIds }
        : {}),
      audit: this.actorAudit(actor, {
        action:
          input.decision === "verified"
            ? AUDIT_ACTIONS.verificationApproved
            : AUDIT_ACTIONS.verificationRejected,
        entityType: "OperatorProfile",
        entityId: view.profile.id,
        redactedSummary: summaryParts.join("; "),
      }),
    });

    if (!updated) {
      throw verificationConflict();
    }

    return toOperatorAdminProfileDto(await this.loadView(operatorId));
  }

  private async changeAccountStatus(
    actor: OperatorAdminActor,
    rawOperatorId: unknown,
    rawInput: unknown,
    nextStatus: OperatorAccountRecord["status"],
  ): Promise<OperatorAdminProfileDto> {
    const operatorId = parseWithZod(
      operatorIdParamSchema,
      rawOperatorId,
    ).toLowerCase();
    const input: AccountActionInput = parseWithZod(
      accountActionSchema,
      rawInput,
    );

    const view = await this.loadView(operatorId);
    if (view.account.status === nextStatus) {
      throw accountInvalidTransition();
    }

    const action =
      nextStatus === "suspended"
        ? AUDIT_ACTIONS.accountSuspended
        : AUDIT_ACTIONS.accountReactivated;
    const summary =
      nextStatus === "suspended"
        ? "Operator account suspended"
        : "Operator account reactivated";

    const updated = await this.repository.recordAccountStatusChange({
      userId: operatorId,
      expectedStatus: view.account.status,
      nextStatus,
      ...(nextStatus === "suspended" ? { revokeSessionsAt: this.now() } : {}),
      audit: this.actorAudit(actor, {
        action,
        entityType: "User",
        entityId: operatorId,
        redactedSummary:
          input.reason !== undefined
            ? `${summary}; reason: ${input.reason}`
            : summary,
      }),
    });

    if (!updated) {
      throw accountConflict();
    }

    return toOperatorAdminProfileDto(await this.loadView(operatorId));
  }

  async suspendOperator(
    actor: OperatorAdminActor,
    rawOperatorId: unknown,
    rawInput: unknown,
  ): Promise<OperatorAdminProfileDto> {
    return this.changeAccountStatus(
      actor,
      rawOperatorId,
      rawInput,
      "suspended",
    );
  }

  async reactivateOperator(
    actor: OperatorAdminActor,
    rawOperatorId: unknown,
    rawInput: unknown,
  ): Promise<OperatorAdminProfileDto> {
    return this.changeAccountStatus(
      actor,
      rawOperatorId,
      rawInput,
      "active",
    );
  }

  async listHistory(
    rawOperatorId: unknown,
  ): Promise<AuditHistoryItemDto[]> {
    const operatorId = parseWithZod(
      operatorIdParamSchema,
      rawOperatorId,
    ).toLowerCase();
    const view = await this.loadView(operatorId);
    const records = await this.repository.listAuditEntries([
      view.profile.id,
      operatorId,
    ]);
    return records.map(toAuditHistoryItemDto);
  }
}
