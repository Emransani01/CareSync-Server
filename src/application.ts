import cookieParser from "cookie-parser";
import express, { type Express } from "express";

import { AccountAdminService } from "./accounts/accountAdminService.js";
import { ClinicAdminService } from "./clinics/clinicService.js";
import type { ClinicRepository } from "./clinics/clinicRepository.js";
import { createMongooseClinicRepository } from "./clinics/mongooseClinicRepository.js";import type { AccountAdminRepository } from "./accounts/accountRepository.js";
import { createMongooseAccountAdminRepository } from "./accounts/mongooseAccountRepository.js";
import { AIConversationService } from "./ai/aiConversationService.js";
import type { AIConversationRepository } from "./ai/aiConversationRepository.js";
import type { AIProvider } from "./ai/aiProvider.js";
import { OpenAICompatibleAIProvider } from "./ai/openAICompatibleProvider.js";
import { createMongooseAIConversationRepository } from "./ai/mongooseAIConversationRepository.js";
import { createMongooseAuditLogRepository } from "./audit/mongooseAuditLogRepository.js";
import type { AuditLogRepository } from "./audit/auditRepository.js";
import { AuditLogService } from "./audit/auditService.js";
import { MedicalDocumentService } from "./documents/medicalDocumentService.js";
import type { MedicalDocumentRepository } from "./documents/medicalDocumentRepository.js";
import { MockPrivateStorageProvider } from "./documents/mockPrivateStorageProvider.js";
import { MongoGridFSPrivateStorageProvider } from "./documents/mongoGridFSPrivateStorageProvider.js";
import { createMongooseMedicalDocumentRepository } from "./documents/mongooseMedicalDocumentRepository.js";
import type { PrivateStorageProvider } from "./documents/privateStorageProvider.js";
import { createAIConversationsRouter } from "./routes/ai.routes.js";
import { createAdminAccountsRouter } from "./routes/adminAccounts.routes.js";
import { createAdminAppointmentsRouter } from "./routes/adminAppointments.routes.js";
import { createAdminClinicsRouter } from "./routes/adminClinics.routes.js";
import { createAdminAuditLogsRouter } from "./routes/adminAudit.routes.js";
import { createMedicalDocumentsRouter } from "./routes/medicalDocuments.routes.js";
import { createMongooseNotificationRepository } from "./notifications/mongooseNotificationRepository.js";
import type { NotificationRepository } from "./notifications/notificationRepository.js";
import { NotificationService } from "./notifications/notificationService.js";
import { createMongooseSupportRepository } from "./support/mongooseSupportRepository.js";
import type { SupportRepository } from "./support/supportRepository.js";
import { SupportService } from "./support/supportService.js";
import { createNotificationsRouter } from "./routes/notifications.routes.js";
import { createAdminSupportRouter, createSupportRouter } from "./routes/support.routes.js";
import { createMongooseAnalyticsRepository } from "./analytics/mongooseAnalyticsRepository.js";
import type { AnalyticsRepository } from "./analytics/analyticsRepository.js";
import { AnalyticsService } from "./analytics/analyticsService.js";
import {
  createAdminAnalyticsRouter,
  createOperatorAnalyticsRouter,
} from "./routes/analytics.routes.js";
import { createAdminPaymentsRouter } from "./routes/adminPayments.routes.js";
import { createAdminTransactionsRouter } from "./routes/adminTransactions.routes.js";
import { createMongooseAppointmentRepository } from "./appointments/mongooseAppointmentRepository.js";
import type { AppointmentRepository } from "./appointments/appointmentRepository.js";
import { AppointmentService } from "./appointments/appointmentService.js";
import { AuthService } from "./auth/authService.js";
import type { AuthRepository } from "./auth/authRepository.js";
import { ClinicalRecordService } from "./clinical/clinicalRecordService.js";
import type { ClinicalRecordRepository } from "./clinical/clinicalRecordRepository.js";
import { createMongooseClinicalRecordRepository } from "./clinical/mongooseClinicalRecordRepository.js";
import { createMongoosePrescriptionRepository } from "./clinical/mongoosePrescriptionRepository.js";
import type { PrescriptionRepository } from "./clinical/prescriptionRepository.js";
import { PrescriptionService } from "./clinical/prescriptionService.js";
import { createMongooseConsultationNoteRepository } from "./clinical/mongooseConsultationNoteRepository.js";
import type { ConsultationNoteRepository } from "./clinical/consultationNoteRepository.js";
import { ConsultationNoteService } from "./clinical/consultationNoteService.js";
import {
  GoogleOAuthHttpProvider,
  GoogleOAuthService,
  type GoogleOAuthProvider,
} from "./auth/googleOAuth.js";
import { createMongooseAuthRepository } from "./auth/mongooseAuthRepository.js";
import { authConfig, type AuthConfig } from "./config/auth.js";
import { loadAIConfig, type AIConfig } from "./config/ai.js";
import { loadImgbbConfig, type ImgbbConfig } from "./config/imgbb.js";
import { loadStripeConfig, type StripeConfig } from "./config/stripe.js";
import type { DepartmentRepository } from "./departments/departmentRepository.js";
import { DepartmentAdminService } from "./departments/departmentService.js";
import { createMongooseDepartmentRepository } from "./departments/mongooseDepartmentRepository.js";
import type { DiscoveryRepository } from "./discovery/discoveryRepository.js";
import { DiscoveryService } from "./discovery/discoveryService.js";
import { createMongooseDiscoveryRepository } from "./discovery/mongooseDiscoveryRepository.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { notFound } from "./middleware/notFound.js";
import { createRequireVerifiedOperatorMiddleware } from "./middleware/requireVerifiedOperator.js";
import { OperatorAdminService } from "./operators/operatorAdminService.js";
import type { OperatorRepository } from "./operators/operatorRepository.js";
import { OperatorProfileService } from "./operators/operatorProfileService.js";
import { createMongooseOperatorRepository } from "./operators/mongooseOperatorRepository.js";
import type { PaymentGateway } from "./payments/paymentGateway.js";
import type { PaymentRepository } from "./payments/paymentRepository.js";
import { PaymentService } from "./payments/paymentService.js";
import type { PaymentRecoveryRepository } from "./payments/paymentRecoveryRepository.js";
import { createMongoosePaymentRecoveryRepository } from "./payments/mongoosePaymentRecoveryRepository.js";
import { PaymentRecoveryService } from "./payments/paymentRecoveryService.js";
import { StripePaymentGateway } from "./payments/stripePaymentGateway.js";
import { createMongoosePaymentRepository } from "./payments/mongoosePaymentRepository.js";
import { createMongooseFavoriteRepository } from "./favorites/mongooseFavoriteRepository.js";
import type { FavoriteRepository } from "./favorites/favoriteRepository.js";
import { FavoriteService } from "./favorites/favoriteService.js";
import { createMongooseReviewRepository } from "./reviews/mongooseReviewRepository.js";
import type { ReviewRepository } from "./reviews/reviewRepository.js";
import { ReviewService } from "./reviews/reviewService.js";
import type { RefundGateway } from "./refunds/refundGateway.js";
import type { RefundRepository } from "./refunds/refundRepository.js";
import { RefundService } from "./refunds/refundService.js";
import { StripeRefundGateway } from "./refunds/stripeRefundGateway.js";
import { createMongooseRefundRepository } from "./refunds/mongooseRefundRepository.js";
import {
  createApiRateLimiter,
  createAuthRateLimiter,
  type AppRateLimitOptions,
  type AuthRateLimitOptions,
  type RateLimitStoreFactory,
} from "./middleware/rateLimit.js";
import {
  createCorsMiddleware,
  createHelmetMiddleware,
} from "./middleware/security.js";
import { createAdminDepartmentsRouter } from "./routes/adminDepartments.routes.js";
import { createAdminOperatorsRouter } from "./routes/adminOperators.routes.js";
import { createAdminDoctorDirectoryImportRouter } from "./routes/adminDoctorDirectoryImport.routes.js";
import { DoctorDirectoryImportService } from "./doctorDirectoryImport/doctorDirectoryImport.js";
import { createAdminRefundsRouter } from "./routes/adminRefunds.routes.js";
import {
  createAdminReviewsRouter,
  createPatientReviewsRouter,
  createPublicReviewsRouter,
} from "./routes/reviews.routes.js";
import { createAppointmentsRouter } from "./routes/appointments.routes.js";
import {
  createOperatorClinicalRecordsRouter,
  createPatientClinicalRecordsRouter,
} from "./routes/clinicalRecords.routes.js";
import {
  createOperatorPrescriptionsRouter,
  createPatientPrescriptionsRouter,
} from "./routes/prescriptions.routes.js";
import {
  createOperatorConsultationNotesRouter,
  createPatientConsultationNotesRouter,
} from "./routes/consultationNotes.routes.js";
import { createFavoritesRouter } from "./routes/favorites.routes.js";
import { createAuthRouter } from "./routes/auth.routes.js";
import { createClinicsRouter } from "./routes/clinics.routes.js";
import { createDepartmentsRouter } from "./routes/departments.routes.js";
import { healthRouter } from "./routes/health.routes.js";
import { createLocationsRouter } from "./routes/locations.routes.js";
import { createOperatorsRouter } from "./routes/operators.routes.js";
import {
  createPaymentsRouter,
  createStripeWebhookRouter,
} from "./routes/payments.routes.js";
import { createOperatorSelfRouter } from "./routes/operatorSelf.routes.js";
import { createOperatorAppointmentsRouter } from "./routes/operatorAppointments.routes.js";
import { createOperatorSchedulingRouter } from "./routes/operatorScheduling.routes.js";
import { createSlotsRouter } from "./routes/slots.routes.js";
import { createMongooseSchedulingRepository } from "./scheduling/mongooseSchedulingRepository.js";
import type { SchedulingRepository } from "./scheduling/schedulingRepository.js";
import { ScheduleLockService } from "./scheduling/scheduleLockService.js";
import { SchedulingService } from "./scheduling/schedulingService.js";
import { ImgbbImageUploader } from "./uploads/imgbbImageUploader.js";
import type { ImageUploader } from "./uploads/imageUploader.js";
import { ImageUploadService } from "./uploads/imageUploadService.js";
import { createUploadsRouter } from "./routes/uploads.routes.js";
import { createAdminVerificationDocumentsRouter, createOperatorVerificationDocumentsRouter } from "./routes/verificationDocuments.routes.js";
import { createMongooseVerificationDocumentRepository } from "./verification/mongooseVerificationDocumentRepository.js";
import type { VerificationDocumentRepository } from "./verification/verificationDocumentRepository.js";
import { VerificationDocumentService } from "./verification/verificationDocumentService.js";

export interface CreateAppOptions {
  config?: AuthConfig;
  stripeConfig?: StripeConfig;
  imgbbConfig?: ImgbbConfig;
  repository?: AuthRepository;
  authService?: AuthService;
  googleOAuthService?: GoogleOAuthService;
  googleOAuthProvider?: GoogleOAuthProvider;
  authRateLimit?: AuthRateLimitOptions;
  rateLimits?: AppRateLimitOptions;
  /** Optional shared-store adapter applied to all rate limiters. */
  rateLimitStoreFactory?: RateLimitStoreFactory;
  trustProxyHops?: number;
  discoveryRepository?: DiscoveryRepository;
  discoveryService?: DiscoveryService;
  operatorRepository?: OperatorRepository;
  operatorProfileService?: OperatorProfileService;
  operatorAdminService?: OperatorAdminService;
  schedulingRepository?: SchedulingRepository;
  scheduleLockService?: ScheduleLockService;
  schedulingService?: SchedulingService;
  appointmentRepository?: AppointmentRepository;
  appointmentService?: AppointmentService;
  clinicalRecordRepository?: ClinicalRecordRepository;
  clinicalRecordService?: ClinicalRecordService;
  prescriptionRepository?: PrescriptionRepository;
  prescriptionService?: PrescriptionService;
  consultationNoteRepository?: ConsultationNoteRepository;
  consultationNoteService?: ConsultationNoteService;
  paymentRepository?: PaymentRepository;
  paymentService?: PaymentService;
  paymentGateway?: PaymentGateway;
  paymentRecoveryRepository?: PaymentRecoveryRepository;
  paymentRecoveryService?: PaymentRecoveryService;
  refundRepository?: RefundRepository;
  refundService?: RefundService;
  refundGateway?: RefundGateway;
  reviewRepository?: ReviewRepository;
  reviewService?: ReviewService;
  favoriteRepository?: FavoriteRepository;
  favoriteService?: FavoriteService;
  notificationRepository?: NotificationRepository;
  notificationService?: NotificationService;
  supportRepository?: SupportRepository;
  supportService?: SupportService;
  analyticsRepository?: AnalyticsRepository;
  analyticsService?: AnalyticsService;
  privateStorageProvider?: PrivateStorageProvider;
  medicalDocumentRepository?: MedicalDocumentRepository;
  medicalDocumentService?: MedicalDocumentService;
  aiProvider?: AIProvider;
  aiConfig?: AIConfig;
  aiPrivacyApproval?: boolean;
  aiMaxRequestsPerWindow?: number;
  aiRateWindowMs?: number;
  aiConversationRepository?: AIConversationRepository;
  aiConversationService?: AIConversationService;
  auditLogRepository?: AuditLogRepository;
  auditLogService?: AuditLogService;
  accountAdminRepository?: AccountAdminRepository;
  accountAdminService?: AccountAdminService;
  clinicRepository?: ClinicRepository;
  clinicService?: ClinicAdminService;
  departmentRepository?: DepartmentRepository;
  departmentService?: DepartmentAdminService;
  imageUploader?: ImageUploader;
  imageUploadService?: ImageUploadService;
  verificationDocumentRepository?: VerificationDocumentRepository;
  verificationDocumentService?: VerificationDocumentService;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const config = options.config ?? authConfig;
  let resolvedStripeConfig: StripeConfig | undefined;
  const getStripeConfig = (): StripeConfig => {
    if (!resolvedStripeConfig) {
      resolvedStripeConfig = options.stripeConfig ?? loadStripeConfig();
    }
    return resolvedStripeConfig;
  };
  const repository = options.repository ?? createMongooseAuthRepository();
  const operatorRepository =
    options.operatorRepository ?? createMongooseOperatorRepository();
  // Wire the directory-name guard for production (both repositories default)
  // and for tests supplying a matching operator repository. A custom auth
  // repository without an operator repository must not reach the default
  // Mongoose repository just because a patient renames their account.
  const shouldWireOperatorDirectoryInvalidator =
    options.operatorRepository !== undefined || options.repository === undefined;
  const authService =
    options.authService ??
    new AuthService({
      repository,
      config,
      ...(shouldWireOperatorDirectoryInvalidator
        ? { operatorDirectoryNameInvalidator: operatorRepository }
        : {}),
    });
  let resolvedAIConfig: AIConfig | undefined;
  const getAIConfig = (): AIConfig => {
    if (!resolvedAIConfig) {
      resolvedAIConfig = options.aiConfig ?? loadAIConfig();
    }
    return resolvedAIConfig;
  };
  let resolvedImgbbConfig: ImgbbConfig | undefined;
  const getImgbbConfig = (): ImgbbConfig => {
    if (!resolvedImgbbConfig) {
      resolvedImgbbConfig = options.imgbbConfig ?? loadImgbbConfig();
    }
    return resolvedImgbbConfig;
  };
  const imageUploadService =
    options.imageUploadService ??
    new ImageUploadService({
      uploader:
        options.imageUploader ??
        new ImgbbImageUploader({ getConfig: getImgbbConfig }),
      profiles: authService,
    });
  const googleOAuthService =
    options.googleOAuthService ??
    new GoogleOAuthService({
      provider:
        options.googleOAuthProvider ??
        new GoogleOAuthHttpProvider({ getConfig: () => config }),
      authService,
      repository,
      config,
    });
  const defaultStoreFactory =
    options.rateLimitStoreFactory ?? options.rateLimits?.storeFactory;
  const rateLimiter = createAuthRateLimiter({
    ...(defaultStoreFactory ? { storeFactory: defaultStoreFactory } : {}),
    ...options.authRateLimit,
  });
  const apiLimiter = createApiRateLimiter({
    limit: 600,
    bucket: "api",
    ...(defaultStoreFactory ? { storeFactory: defaultStoreFactory } : {}),
    ...options.rateLimits?.api,
  });
  const writeLimiter = createApiRateLimiter({
    limit: 120,
    code: "WRITE_RATE_LIMITED",
    message: "Too many changes. Please wait before trying again.",
    bucket: "write",
    ...(defaultStoreFactory ? { storeFactory: defaultStoreFactory } : {}),
    ...options.rateLimits?.write,
  });
  const paymentLimiter = createApiRateLimiter({
    limit: 90,
    code: "PAYMENT_RATE_LIMITED",
    message: "Too many payment requests. Please wait before trying again.",
    bucket: "payment",
    ...(defaultStoreFactory ? { storeFactory: defaultStoreFactory } : {}),
    ...options.rateLimits?.payment,
  });
  const refundLimiter = createApiRateLimiter({
    limit: 60,
    code: "REFUND_RATE_LIMITED",
    message: "Too many refund requests. Please wait before trying again.",
    bucket: "refund",
    ...(defaultStoreFactory ? { storeFactory: defaultStoreFactory } : {}),
    ...options.rateLimits?.refund,
  });
  const uploadLimiter = createApiRateLimiter({
    limit: 40,
    code: "UPLOAD_RATE_LIMITED",
    message: "Too many uploads. Please wait before trying again.",
    bucket: "upload",
    ...(defaultStoreFactory ? { storeFactory: defaultStoreFactory } : {}),
    ...options.rateLimits?.upload,
  });
  const verificationUploadLimiter = createApiRateLimiter({
    limit: 20,
    code: "UPLOAD_RATE_LIMITED",
    message:
      "Too many verification document uploads. Please wait before trying again.",
    bucket: "verification-upload",
    ...(defaultStoreFactory ? { storeFactory: defaultStoreFactory } : {}),
  });
  const supportLimiter = createApiRateLimiter({
    limit: 60,
    code: "SUPPORT_RATE_LIMITED",
    message: "Too many support requests. Please wait before trying again.",
    bucket: "support",
    ...(defaultStoreFactory ? { storeFactory: defaultStoreFactory } : {}),
    ...options.rateLimits?.support,
  });
  const reviewLimiter = createApiRateLimiter({
    limit: 90,
    code: "REVIEW_RATE_LIMITED",
    message: "Too many review requests. Please wait before trying again.",
    bucket: "review",
    ...(defaultStoreFactory ? { storeFactory: defaultStoreFactory } : {}),
    ...options.rateLimits?.review,
  });
  const discoveryService =
    options.discoveryService ??
    new DiscoveryService({
      repository:
        options.discoveryRepository ?? createMongooseDiscoveryRepository(),
    });
  const operatorProfileService =
    options.operatorProfileService ??
    new OperatorProfileService({ repository: operatorRepository });
  const requireVerifiedOperator = createRequireVerifiedOperatorMiddleware({
    repository: operatorRepository,
  });
  const verificationDocumentRepository =
    options.verificationDocumentRepository ??
    createMongooseVerificationDocumentRepository();
  const operatorAdminService =
    options.operatorAdminService ??
    new OperatorAdminService({
      repository: operatorRepository,
      verificationDocuments: verificationDocumentRepository,
    });
  const doctorDirectoryImportService = new DoctorDirectoryImportService();
  const notificationRepository =
    options.notificationRepository ?? createMongooseNotificationRepository();
  const notificationService =
    options.notificationService ??
    new NotificationService({ repository: notificationRepository });
  const schedulingRepository =
    options.schedulingRepository ?? createMongooseSchedulingRepository();
  const scheduleLockService =
    options.scheduleLockService ??
    new ScheduleLockService({ repository: schedulingRepository });
  const schedulingService =
    options.schedulingService ??
    new SchedulingService({
      repository: schedulingRepository,
      lockService: scheduleLockService,
    });
  const paymentRepository =
    options.paymentRepository ?? createMongoosePaymentRepository();
  const auditLogRepository =
    options.auditLogRepository ?? createMongooseAuditLogRepository();
  const appointmentRepository =
    options.appointmentRepository ?? createMongooseAppointmentRepository();
  const appointmentService =
    options.appointmentService ??
    new AppointmentService({
      repository: appointmentRepository,
      lockService: scheduleLockService,
      payments: paymentRepository,
      audit: auditLogRepository,
      notifier: notificationService,
    });
  const clinicalRecordRepository =
    options.clinicalRecordRepository ??
    createMongooseClinicalRecordRepository();
  const clinicalRecordService =
    options.clinicalRecordService ??
    new ClinicalRecordService({
      repository: clinicalRecordRepository,
      appointments: appointmentRepository,
    });
  const prescriptionRepository =
    options.prescriptionRepository ?? createMongoosePrescriptionRepository();
  const prescriptionService =
    options.prescriptionService ??
    new PrescriptionService({
      repository: prescriptionRepository,
      appointments: appointmentRepository,
    });
  const consultationNoteRepository =
    options.consultationNoteRepository ??
    createMongooseConsultationNoteRepository();
  const consultationNoteService =
    options.consultationNoteService ??
    new ConsultationNoteService({
      repository: consultationNoteRepository,
      appointments: appointmentRepository,
    });
  const paymentGateway =
    options.paymentGateway ??
    new StripePaymentGateway({ config: getStripeConfig() });
  const paymentRecoveryRepository =
    options.paymentRecoveryRepository ??
    createMongoosePaymentRecoveryRepository();
  const paymentRecoveryService =
    options.paymentRecoveryService ??
    new PaymentRecoveryService({
      repository: paymentRecoveryRepository,
      payments: paymentRepository,
    });
  const paymentService =
    options.paymentService ??
    new PaymentService({
      repository: paymentRepository,
      appointmentRepository,
      appointmentService,
      gateway: paymentGateway,
      recoveries: paymentRecoveryRepository,
      notifier: notificationService,
    });
  const refundGateway =
    options.refundGateway ??
    new StripeRefundGateway({ config: getStripeConfig() });
  const refundRepository =
    options.refundRepository ?? createMongooseRefundRepository();
  const refundService =
    options.refundService ??
    new RefundService({
      repository: refundRepository,
      paymentRepository,
      lockService: scheduleLockService,
      gateway: refundGateway,
      notifier: notificationService,
    });
  const reviewRepository =
    options.reviewRepository ?? createMongooseReviewRepository();
  const reviewService =
    options.reviewService ??
    new ReviewService({
      repository: reviewRepository,
      appointmentRepository,
      discoveryService,
    });
  const favoriteRepository =
    options.favoriteRepository ?? createMongooseFavoriteRepository();
  const favoriteService =
    options.favoriteService ??
    new FavoriteService({
      repository: favoriteRepository,
      discoveryService,
    });
  const supportRepository =
    options.supportRepository ?? createMongooseSupportRepository();
  const supportService =
    options.supportService ??
    new SupportService({
      repository: supportRepository,
      users: repository,
      notifier: notificationService,
    });
  const analyticsRepository =
    options.analyticsRepository ?? createMongooseAnalyticsRepository();
  const analyticsService =
    options.analyticsService ??
    new AnalyticsService({ repository: analyticsRepository });
  const privateStorageProvider =
    options.privateStorageProvider ??
    (config.nodeEnv === "test"
      ? new MockPrivateStorageProvider()
      : new MongoGridFSPrivateStorageProvider());
  const verificationDocumentService =
    options.verificationDocumentService ??
    new VerificationDocumentService({
      repository: verificationDocumentRepository,
      storage: privateStorageProvider,
      operators: operatorRepository,
    });
  const medicalDocumentRepository =
    options.medicalDocumentRepository ??
    createMongooseMedicalDocumentRepository();
  const medicalDocumentService =
    options.medicalDocumentService ??
    new MedicalDocumentService({
      repository: medicalDocumentRepository,
      storage: privateStorageProvider,
      appointments: appointmentRepository,
    });
  const aiProvider =
    options.aiProvider ??
    new OpenAICompatibleAIProvider({ getConfig: getAIConfig });
  const aiConversationRepository =
    options.aiConversationRepository ??
    createMongooseAIConversationRepository();
  const aiConversationService =
    options.aiConversationService ??
    new AIConversationService({
      repository: aiConversationRepository,
      provider: aiProvider,
      discovery: discoveryService,
      privacyApproval: options.aiPrivacyApproval ?? true,
      ...(options.aiMaxRequestsPerWindow !== undefined
        ? { maxRequestsPerWindow: options.aiMaxRequestsPerWindow }
        : {}),
      ...(options.aiRateWindowMs !== undefined
        ? { rateWindowMs: options.aiRateWindowMs }
        : {}),
    });
  const auditLogService =
    options.auditLogService ?? new AuditLogService({ repository: auditLogRepository });
  const accountAdminRepository =
    options.accountAdminRepository ?? createMongooseAccountAdminRepository();
  const accountAdminService =
    options.accountAdminService ??
    new AccountAdminService({ repository: accountAdminRepository });
  const departmentRepository =
    options.departmentRepository ?? createMongooseDepartmentRepository();
  const departmentService =
    options.departmentService ??
    new DepartmentAdminService({ repository: departmentRepository });
  const clinicRepository =
    options.clinicRepository ?? createMongooseClinicRepository();
  const clinicService =
    options.clinicService ??
    new ClinicAdminService({ repository: clinicRepository });

  const app = express();
  app.set("trust proxy", options.trustProxyHops ?? 0);
  app.disable("x-powered-by");
  app.use(createHelmetMiddleware());
  app.use(createCorsMiddleware(config.corsOrigins));
  // Stripe webhooks must receive the raw request bytes for signature
  // verification, so this route is mounted before express.json().
  app.use(
    "/api/v1/payments/stripe/webhook",
    createStripeWebhookRouter({ paymentService }),
  );
  // Private medical document uploads carry bounded base64 payloads up to the
  // documented per-file limit; all other JSON routes stay at the tighter 1 MB
  // default. The documents parser runs first so the global parser skips an
  // already-parsed body.
  app.use("/api/v1/documents", express.json({ limit: "4mb" }));
  // Profile image uploads accept bounded base64 image payloads.
  app.use("/api/v1/uploads", express.json({ limit: "8mb" }));
  // Operator credential uploads carry up to 2 MB of document bytes as base64
  // (about 2.7 MB) plus JSON overhead. This route-specific parser must run
  // before the 1 MB global parser.
  app.use(
    "/api/v1/operators/me/verification-documents",
    express.json({ limit: "4mb" }),
  );
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());

  // Compatibility aliases for the Assignment's literal unversioned challenge
  // routes (`/api/appointments`, `/api/slots`, `/api/admin/*`). Rewriting
  // before the v1 limiters and routes gives each alias the exact same auth,
  // validation, rate limits, and handlers as its canonical `/api/v1` path.
  app.use((request, _response, next) => {
    const suffixIndex = request.url.search(/[?#]/);
    const pathname =
      suffixIndex === -1 ? request.url : request.url.slice(0, suffixIndex);
    const suffix = suffixIndex === -1 ? "" : request.url.slice(suffixIndex);
    const isCompatibilityAlias = [
      "/api/appointments",
      "/api/slots",
      "/api/admin",
    ].some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    );
    if (isCompatibilityAlias) {
      request.url = `/api/v1${pathname.slice("/api".length)}${suffix}`;
    }
    next();
  });

  app.use("/api/v1/health", healthRouter);
  // Health is exempt. Everything else gets a broad API limit, an additional
  // write-method limit, and stricter area limits. The Stripe webhook is
  // registered above and is intentionally exempt.
  app.use("/api/v1", apiLimiter);
  app.use("/api/v1", (request, response, next) => {
    if (
      request.method === "GET" ||
      request.method === "HEAD" ||
      request.method === "OPTIONS"
    ) {
      next();
      return;
    }
    writeLimiter(request, response, next);
  });
  app.use("/api/v1/payments", paymentLimiter);
  app.use("/api/v1/admin/refunds", refundLimiter);
  app.use("/api/v1/uploads", uploadLimiter);
  // Only credential uploads are limited here; listing, inspection, and
  // deletion keep the normal API/write limits.
  app.use(
    "/api/v1/operators/me/verification-documents",
    (request, response, next) => {
      if (request.method === "POST") {
        verificationUploadLimiter(request, response, next);
        return;
      }
      next();
    },
  );
  app.use("/api/v1/support-tickets", supportLimiter);
  app.use("/api/v1/admin/support-tickets", supportLimiter);
  app.use("/api/v1/reviews", reviewLimiter);
  app.use("/api/v1/admin/reviews", reviewLimiter);
  app.use(
    "/api/v1/auth",
    createAuthRouter({
      authService,
      googleOAuthService,
      config,
      rateLimiter,
    }),
  );
  app.use(
    "/api/v1/uploads",
    createUploadsRouter({
      authService,
      config,
      imageUploadService,
    }),
  );
  // Public review/rating routes are mounted before operator detail discovery.
  app.use("/api/v1", createPublicReviewsRouter(reviewService));
  app.use(
    "/api/v1/reviews",
    createPatientReviewsRouter({
      authService,
      config,
      reviewService,
    }),
  );
  app.use(
    "/api/v1/favorites",
    createFavoritesRouter({
      authService,
      config,
      favoriteService,
    }),
  );
  app.use(
    "/api/v1/notifications",
    createNotificationsRouter({
      authService,
      config,
      notificationService,
    }),
  );
  app.use(
    "/api/v1/support-tickets",
    createSupportRouter({
      authService,
      config,
      supportService,
    }),
  );
  // Mounted before public operator discovery so `/me` is never treated as an
  // operator id by `GET /api/v1/operators/:id`.
  app.use(
    "/api/v1/operators/me",
    createOperatorSelfRouter({
      authService,
      config,
      profileService: operatorProfileService,
    }),
  );
  app.use(
    "/api/v1/operators/me",
    createOperatorSchedulingRouter({
      authService,
      config,
      schedulingService,
    }),
  );
  // Mounted before the verified-only operator routers: Express runs a mounted
  // router's `use` middleware for every request under its prefix, so a pending
  // operator must reach this application-document route first.
  app.use(
    "/api/v1/operators/me/verification-documents",
    createOperatorVerificationDocumentsRouter({
      authService,
      config,
      documentService: verificationDocumentService,
    }),
  );
  app.use(
    "/api/v1/operators/me",
    createOperatorAppointmentsRouter({
      authService,
      config,
      appointmentService,
      paymentService,
      requireVerifiedOperator,
    }),
  );
  app.use(
    "/api/v1/operators/me",
    createOperatorClinicalRecordsRouter({
      authService,
      config,
      clinicalRecordService,
      requireVerifiedOperator,
    }),
  );
  app.use(
    "/api/v1/operators/me",
    createOperatorPrescriptionsRouter({
      authService,
      config,
      prescriptionService,
      requireVerifiedOperator,
    }),
  );
  app.use(
    "/api/v1/operators/me",
    createOperatorConsultationNotesRouter({
      authService,
      config,
      consultationNoteService,
      requireVerifiedOperator,
    }),
  );
  app.use("/api/v1/operators", createOperatorsRouter(discoveryService));
  app.use("/api/v1/slots", createSlotsRouter(schedulingService));
  app.use(
    "/api/v1/appointments",
    createAppointmentsRouter({
      authService,
      config,
      appointmentService,
    }),
  );
  app.use(
    "/api/v1/clinical-records",
    createPatientClinicalRecordsRouter({
      authService,
      config,
      clinicalRecordService,
    }),
  );
  app.use(
    "/api/v1/prescriptions",
    createPatientPrescriptionsRouter({
      authService,
      config,
      prescriptionService,
    }),
  );
  app.use(
    "/api/v1/consultation-notes",
    createPatientConsultationNotesRouter({
      authService,
      config,
      consultationNoteService,
    }),
  );
  app.use(
    "/api/v1/documents",
    createMedicalDocumentsRouter({
      authService,
      config,
      documentService: medicalDocumentService,
    }),
  );
  app.use(
    "/api/v1/ai/conversations",
    createAIConversationsRouter({
      authService,
      config,
      aiService: aiConversationService,
    }),
  );
  app.use(
    "/api/v1/payments",
    createPaymentsRouter({
      authService,
      config,
      paymentService,
    }),
  );
  app.use(
    "/api/v1/admin/operators",
    createAdminOperatorsRouter({
      authService,
      config,
      adminService: operatorAdminService,
    }),
  );
  app.use(
    "/api/v1/admin/doctor-directory-imports",
    createAdminDoctorDirectoryImportRouter({
      authService,
      config,
      service: doctorDirectoryImportService,
    }),
  );
  app.use(
    "/api/v1/admin/clinics",
    createAdminClinicsRouter({
      authService,
      config,
      clinicService,
    }),
  );
  app.use(
    "/api/v1/admin",
    createAdminVerificationDocumentsRouter({
      authService,
      config,
      documentService: verificationDocumentService,
    }),
  );
  app.use(
    "/api/v1/admin/refunds",
    createAdminRefundsRouter({
      authService,
      config,
      refundService,
    }),
  );
  app.use(
    "/api/v1/admin/reviews",
    createAdminReviewsRouter({
      authService,
      config,
      reviewService,
    }),
  );
  app.use(
    "/api/v1/admin/support-tickets",
    createAdminSupportRouter({
      authService,
      config,
      supportService,
    }),
  );
  app.use(
    "/api/v1/admin/accounts",
    createAdminAccountsRouter({
      authService,
      config,
      accountService: accountAdminService,
    }),
  );
  app.use(
    "/api/v1/admin/departments",
    createAdminDepartmentsRouter({
      authService,
      config,
      departmentService,
    }),
  );
  app.use(
    "/api/v1/admin/audit-logs",
    createAdminAuditLogsRouter({
      authService,
      config,
      auditService: auditLogService,
    }),
  );
  const analyticsRouter = createOperatorAnalyticsRouter({
    authService,
    config,
    analyticsService,
    requireVerifiedOperator,
  });
  app.use("/api/v1/analytics", analyticsRouter);
  // Compatibility alias for the Assignment route `/api/analytics/operator`.
  // This mount is outside `/api/v1`, so it needs the general API limiter too.
  app.use("/api/analytics", apiLimiter);
  app.use("/api/analytics", analyticsRouter);
  app.use(
    "/api/v1/admin/analytics",
    createAdminAnalyticsRouter({
      authService,
      config,
      analyticsService,
    }),
  );
  app.use(
    "/api/v1/admin/transactions",
    createAdminTransactionsRouter({
      authService,
      config,
      paymentService,
    }),
  );
  app.use(
    "/api/v1/admin/appointments",
    createAdminAppointmentsRouter({
      authService,
      config,
      appointmentService,
    }),
  );
  app.use(
    "/api/v1/admin/payments",
    createAdminPaymentsRouter({
      authService,
      config,
      paymentService,
      recoveryService: paymentRecoveryService,
    }),
  );
  app.use("/api/v1/clinics", createClinicsRouter(discoveryService));
  app.use("/api/v1/departments", createDepartmentsRouter(discoveryService));
  app.use("/api/v1/locations", createLocationsRouter());

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

export const app = createApp();



