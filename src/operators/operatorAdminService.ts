import { parseWithZod } from "../utils/validation.js";
import type {
  BmdcConfirmationStatus,
  VerificationStatus,
} from "../models/shared/enums.js";
import {
  bmdcConfirmationIdParamSchema,
  bmdcDecisionSchema,
  type BmdcDecisionInput,
} from "../validation/bmdc.schemas.js";
import {
  accountActionSchema,
  operatorIdParamSchema,
  operatorListQuerySchema,
  profileProvenanceDecisionSchema,
  directoryReviewDecisionSchema,
  verificationDecisionSchema,
  type AccountActionInput,
  type DirectoryReviewDecisionInput,
  type ProfileProvenanceDecisionInput,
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
  bmdcConfirmationInvalidTransition,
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
import {
  directoryApprovalExpiration,
  evaluateDirectoryReadiness,
  isProfileProvenanceStale,
} from "./profileProvenance.js";
import {
  isAuthoritativeBmdcDocumentType,
  isAuthoritativeBmdcEvidenceSource,
  isAuthoritativeBmdcEvidenceType,
} from "./bmdcRegistration.js";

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

/**
 * Allowed BM&DC confirmation transitions. A registration submission moves the
 * status from `not_submitted`/any prior state to `pending`; admins can then
 * record an internal review, official confirmation based on authoritative
 * evidence, or a rejection. Revocation from confirmed to rejected is allowed.
 */
export const ALLOWED_BMDC_TRANSITIONS: Readonly<
  Record<BmdcConfirmationStatus, readonly BmdcConfirmationStatus[]>
> = Object.freeze({
  not_submitted: [],
  pending: [
    "internally_reviewed",
    "officially_confirmed",
    "rejected",
  ],
  internally_reviewed: ["officially_confirmed", "rejected"],
  officially_confirmed: ["rejected"],
  rejected: ["internally_reviewed", "officially_confirmed"],
});

export function isBmdcTransitionAllowed(
  from: BmdcConfirmationStatus,
  to: BmdcConfirmationStatus,
): boolean {
  return ALLOWED_BMDC_TRANSITIONS[from].includes(to);
}

const AUDIT_ACTIONS = {
  verificationApproved: "operator.verification.approved",
  verificationRejected: "operator.verification.rejected",
  bmdcInternallyReviewed: "operator.bmdc.internally_reviewed",
  bmdcOfficiallyConfirmed: "operator.bmdc.officially_confirmed",
  bmdcRejected: "operator.bmdc.rejected",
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

    const [department, specialties, clinics] = await Promise.all([
      this.repository.findDepartmentById(profile.departmentId),
      this.repository.findDepartmentsByIds([
        profile.departmentId,
        ...profile.specialtyDepartmentIds,
      ]),
      this.repository.findClinicsByIds(profile.clinicIds),
    ]);

    return { account, profile, department, specialties, clinics };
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
      ...(query.bmdcConfirmationStatus !== undefined
        ? { bmdcConfirmationStatus: query.bmdcConfirmationStatus }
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

  private async directoryReadiness(view: OperatorProfileView) {
    const readiness = evaluateDirectoryReadiness(
      view.profile,
      view.account.name,
      this.now(),
    );
    const potentialDuplicates =
      await this.repository.findPotentialDuplicateProfiles(
        view.account.id,
        view.account.name,
        view.profile.clinicIds,
      );
    return { ...readiness, potentialDuplicates };
  }

  async getOperator(rawOperatorId: unknown): Promise<OperatorAdminProfileDto> {
    const operatorId = parseWithZod(operatorIdParamSchema, rawOperatorId);
    const view = await this.loadView(operatorId.toLowerCase());
    return toOperatorAdminProfileDto(
      view,
      await this.directoryReadiness(view),
      this.now(),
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
    const documents =
      documentIds.length > 0 && this.verificationDocuments
        ? await this.verificationDocuments.findDocumentsByIds(documentIds)
        : [];
    const byId = new Map(documents.map((document) => [document.id, document]));
    if (documentIds.length > 0) {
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

    // Approval requires inspected medical-license evidence. Other document
    // types (degree, government id, clinic proof, other) may supplement but
    // never substitute for it. Rejection stays available without documents.
    if (input.decision === "verified") {
      if (documentIds.length === 0) {
        throw invalidReference(
          "verificationDocumentIds",
          "Select at least one medical license document before approving.",
        );
      }
      const hasMedicalLicense = documentIds.some(
        (id) => byId.get(id)?.documentType === "medical_license",
      );
      if (!hasMedicalLicense) {
        throw invalidReference(
          "verificationDocumentIds",
          "At least one selected document must be a medical license.",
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
      ...(input.decision === "rejected" && input.reason !== undefined
        ? { rejectionReason: input.reason }
        : {}),
      ...(documentIds.length > 0
        ? { verificationDocumentIds: documentIds }
        : {}),
      decidedAt: now,
      decidedBy: actor.actorId,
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

  async decideProfileProvenance(
    actor: OperatorAdminActor,
    rawOperatorId: unknown,
    rawSourceId: unknown,
    rawInput: unknown,
  ): Promise<OperatorAdminProfileDto> {
    const operatorId = parseWithZod(
      operatorIdParamSchema,
      rawOperatorId,
    ).toLowerCase();
    const sourceId = parseWithZod(operatorIdParamSchema, rawSourceId).toLowerCase();
    const input: ProfileProvenanceDecisionInput = parseWithZod(
      profileProvenanceDecisionSchema,
      rawInput,
    );
    const view = await this.loadView(operatorId);
    const source = view.profile.profileProvenance.find(
      (entry) => entry.id === sourceId,
    );
    if (!source) {
      throw resourceNotFound();
    }
    if (
      input.decision === "accepted" &&
      isProfileProvenanceStale(source.checkedAt, this.now())
    ) {
      throw invalidReference(
        "decision",
        "Outdated source information cannot be accepted; submit a current source reference.",
      );
    }
    const decidedAt = this.now();
    const updated = await this.repository.recordProfileProvenanceDecision({
      userId: operatorId,
      sourceId,
      expectedStatus: source.reviewStatus,
      decision: input.decision,
      decidedAt,
      decidedBy: actor.actorId,
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
      invalidateDirectoryReview: view.profile.directoryRecordType === "real",
      audit: this.actorAudit(actor, {
        action: "operator.directory.provenance_reviewed",
        entityType: "OperatorProfile",
        entityId: view.profile.id,
        redactedSummary: `Profile source ${input.decision}; field: ${source.field}`,
      }),
    });
    if (!updated) {
      throw verificationConflict();
    }
    const nextView = await this.loadView(operatorId);
    return toOperatorAdminProfileDto(
      nextView,
      await this.directoryReadiness(nextView),
      this.now(),
    );
  }

  async decideDirectoryReview(
    actor: OperatorAdminActor,
    rawOperatorId: unknown,
    rawInput: unknown,
  ): Promise<OperatorAdminProfileDto> {
    const operatorId = parseWithZod(
      operatorIdParamSchema,
      rawOperatorId,
    ).toLowerCase();
    const input: DirectoryReviewDecisionInput = parseWithZod(
      directoryReviewDecisionSchema,
      rawInput,
    );
    const view = await this.loadView(operatorId);
    const readiness = await this.directoryReadiness(view);
    if (
      input.decision === "approved" &&
      view.profile.verificationStatus !== "verified"
    ) {
      throw invalidReference(
        "decision",
        "CareSync credential review must be complete before a real directory record can be approved.",
      );
    }
    if (input.decision === "approved" && !readiness.ready) {
      throw invalidReference(
        "decision",
        "Approval requires current, accepted provenance for every public profile claim and no unresolved source conflicts.",
      );
    }
    if (
      input.decision === "approved" &&
      readiness.potentialDuplicates.length > 0 &&
      !input.duplicateCheckCompleted
    ) {
      throw invalidReference(
        "duplicateCheckCompleted",
        "Review the possible duplicate profiles and confirm the duplicate check before approval.",
      );
    }

    const decisionAt = this.now();
    const approvalExpiresAt =
      input.decision === "approved"
        ? directoryApprovalExpiration(view.profile, view.account.name, decisionAt)
        : null;
    if (input.decision === "approved" && !approvalExpiresAt) {
      throw invalidReference(
        "decision",
        "Current accepted provenance is required for every public claim before approval.",
      );
    }
    const updated = await this.repository.recordDirectoryReviewDecision({
      userId: operatorId,
      expectedStatus: view.profile.directoryReviewStatus,
      decision: input.decision,
      decidedAt: decisionAt,
      decidedBy: actor.actorId,
      reason: input.reason,
      ...(approvalExpiresAt ? { approvalExpiresAt } : {}),
      audit: this.actorAudit(actor, {
        action: `operator.directory.${input.decision}`,
        entityType: "OperatorProfile",
        entityId: view.profile.id,
        redactedSummary: `Real doctor directory ${input.decision}; reason: ${input.reason}`,
      }),
    });
    if (!updated) {
      throw verificationConflict();
    }
    const nextView = await this.loadView(operatorId);
    return toOperatorAdminProfileDto(
      nextView,
      await this.directoryReadiness(nextView),
      this.now(),
    );
  }

  /**
   * Admin BM&DC evidence decision. Authoritative (`officially_confirmed`)
   * requires inspected private BM&DC-issued documents or an official portal
   * record plus explicit attestation; it records CareSync's documentary
   * review, never a statement issued by BM&DC.
   */
  async decideBmdcConfirmation(
    actor: OperatorAdminActor,
    rawOperatorId: unknown,
    rawInput: unknown,
  ): Promise<OperatorAdminProfileDto> {
    const operatorId = parseWithZod(
      bmdcConfirmationIdParamSchema,
      rawOperatorId,
    ).toLowerCase();
    const input: BmdcDecisionInput = parseWithZod(
      bmdcDecisionSchema,
      rawInput,
    );

    const view = await this.loadView(operatorId);
    const currentStatus: BmdcConfirmationStatus =
      view.profile.bmdcConfirmationStatus ?? "not_submitted";
    if (!view.profile.bmdcRegistrationNumber) {
      throw invalidReference(
        "registrationNumber",
        "The doctor must submit a BM&DC registration number before evidence review.",
      );
    }
    if (!isBmdcTransitionAllowed(currentStatus, input.decision)) {
      throw bmdcConfirmationInvalidTransition();
    }
    if (
      input.decision !== "rejected" &&
      view.profile.verificationStatus !== "verified"
    ) {
      throw verificationInvalidTransition();
    }

    const documentIds = input.verificationDocumentIds.map((id) =>
      id.toLowerCase(),
    );
    const documents =
      this.verificationDocuments !== undefined
        ? await this.verificationDocuments.findDocumentsByIds(documentIds)
        : [];
    const byId = new Map(documents.map((document) => [document.id, document]));
    const allValid = documentIds.every((id) => {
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
    if (
      input.decision === "officially_confirmed" &&
      !documentIds.some((id) =>
        isAuthoritativeBmdcDocumentType(byId.get(id)?.documentType ?? "other"),
      )
    ) {
      throw invalidReference(
        "verificationDocumentIds",
        "At least one selected document must be a BM&DC-issued certificate, verification letter, or official portal record.",
      );
    }
    if (
      input.decision === "officially_confirmed" &&
      (!isAuthoritativeBmdcEvidenceSource(input.evidenceSource) ||
        !isAuthoritativeBmdcEvidenceType(input.evidenceType))
    ) {
      throw invalidReference(
        "evidenceSource",
        "Official confirmation requires authoritative BM&DC evidence source and type.",
      );
    }

    const now = this.now();
    const action =
      input.decision === "officially_confirmed"
        ? AUDIT_ACTIONS.bmdcOfficiallyConfirmed
        : input.decision === "internally_reviewed"
          ? AUDIT_ACTIONS.bmdcInternallyReviewed
          : AUDIT_ACTIONS.bmdcRejected;
    // Metadata-only audit: never document contents, registration numbers, or storage keys.
    const summaryParts = [
      `BM&DC evidence decision: ${input.decision}`,
      `source: ${input.evidenceSource}`,
      `type: ${input.evidenceType}`,
      `documents: ${documentIds.length}`,
    ];
    if (input.reason !== undefined) {
      summaryParts.push(`reason: ${input.reason}`);
    }

    const updated = await this.repository.recordBmdcDecision({
      userId: operatorId,
      expectedStatus: currentStatus,
      nextStatus: input.decision,
      decision: input.decision,
      evidenceSource: input.evidenceSource,
      evidenceType: input.evidenceType,
      documentIds,
      decidedAt: now,
      decidedBy: actor.actorId,
      ...(input.decision === "officially_confirmed"
        ? { confirmedAt: now }
        : {}),
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
      audit: this.actorAudit(actor, {
        action,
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
