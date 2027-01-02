// biome-ignore-all assist/source/organizeImports: Preserve grouped service barrel exports.
export { AppAccessUnavailableError, appAccessAuthority, canUseApp, usableAppIds } from "./app-access";
export { ipa } from "./ipa";
export { accounts } from "./accounts";
export { accountsAppService } from "./accounts";
export { posix as linuxIdentities, PosixError } from "./accounts/posix";
export type { PosixCandidate } from "./accounts/posix";
export { accountIdentities, AccountIdentityError } from "./accounts/identities";
export type { AccountIdentityUser, AccountIdentityGroup, AccountIdentityPage, AccountIdentityAvailability } from "./accounts/identities";
export type { AccountIdentityReconciliation } from "./accounts/identity-reconciliation";
export { getAppWorkloadCredential } from "../_internal/workload-credential";
export { providers } from "./providers";
export { createAllowedNetworkFetch } from "./allowed-network-fetch";
export { requestPublicHttps, type PublicHttpInput } from "./public-http";
export { authFlows } from "./auth-flows";
export { toPgIntArray, toPgTextArray, toPgUuidArray, escapeLikePattern, isUniqueViolation } from "./postgres";

export { logger, logging, TRACE_STUCK_AFTER_MS, trace, withObservabilityRead } from "./logging";
export { databaseFailure, errorStack, errorText } from "./logging/database-error";
export { redactSensitivePath } from "./logging/redaction";
export {
  createRuntimeLifecycle,
  createRuntimeTaskTracker,
  stopRuntimeJobs,
  startRuntimeInterval,
  startRuntimeHeartbeat,
  stopRuntimeResources,
  superviseRuntimeTask,
} from "./runtime-lifecycle";
export { isScheduleConfigurationError } from "./schedule-configuration";
export { backgroundWork } from "./runtime-quiesce";
export { withoutRequestSql } from "../runtime/request-sql";
export type { RuntimeTaskFailure, RuntimeTaskTracker } from "./runtime-lifecycle";
export type {
  LogEntry,
  TraceAttributeValue,
  TraceAttributes,
  TraceCategory,
  TraceContext,
  TraceEvent,
  TraceListFilter,
  TraceRunStats,
  TraceSuccessMinutes,
  TraceSeverity,
  TraceSpan,
  TraceSpanKind,
  TraceSourceGroup,
  TraceStatus,
  TraceSummary,
  TraceWindow,
} from "./logging";
export { audit } from "./audit";
export type {
  AuditActionGroup,
  AuditActor,
  AuditBrowseConfig,
  AuditBrowsePage,
  AuditEvent,
  AuditListFilter,
  AuditOutcome,
  AuditRecordParams,
  AuditTarget,
} from "./audit";

export {
  GATEWAY_TELEMETRY_TENANT,
  ROUTE_TEMPLATE_HEADER,
  buildGatewayRouteSnapshot,
  gatewayTelemetryTopic,
  latestGatewayRouteSnapshot,
  listGatewayRouteSnapshots,
  publishGatewayRouteSnapshot,
  watchGatewayDomainChanges,
  publishRequestTelemetry,
  removeGatewayRouteSnapshot,
} from "./gateway";
export type { GatewayRouteSnapshot, GatewayRouteSnapshotInput, GatewayRouteWarning, GatewayTelemetryEvent } from "./gateway";

export { notificationBatches, notifications } from "./notifications";
export { registerNotificationChannel } from "./notifications/channels";
export { startNotificationRuntime, stopNotificationRuntime } from "./notifications/runtime";
export { browserNotifications } from "./notifications/browser";
export type {
  NotificationBatch,
  NotificationBatchPreview,
  NotificationBatchRecipient,
  NotificationBatchRecipientStatus,
  NotificationBatchSelection,
  NotificationBatchStatus,
  NotificationType,
  NotificationStatus,
  SendNotificationParams,
  SendToUserParams,
  NotificationMessage,
} from "./notifications";
export type { NotificationChannelDriver } from "./notifications/channels";
export type { TypedNotificationDeliveryStatus, TypedNotificationSendResult } from "./notifications/platform";
export { announcements } from "./announcements";
export type { AnnouncementsService } from "./announcements";

export { session } from "./session";
export {
  CODE_VERSION_ENTRY_APP_ID,
  CODE_VERSION_MANDATE_WORKLOAD_TYPE,
  mandateMetrics,
  mandates,
  startMandateMaintenance,
} from "./mandates";
export type {
  CapabilityGrant,
  CodeVersionMandateBinding,
  MandateGrant,
  Mandate,
  MandateInteractiveAuthority,
  MandateIssueAuthority,
  MandateListScope,
  MandateMetricName,
  MandateMutationAuthority,
  MandatePolicyV1,
  MandateState,
  MandateSubject,
} from "./mandates";
export { serviceAccounts } from "./service-accounts";
export type {
  ServiceAccount,
  ServiceAccountKind,
  ServiceAccountStatus,
  StandaloneServiceAccountKind,
  StoredActor,
} from "./service-accounts";
export { serviceAccountUsesOwnGrants, serviceAccountMayHoldCredentials, STANDALONE_SERVICE_ACCOUNT_KINDS } from "./service-accounts";
export {
  actsForPersonId,
  isAccountOfObject,
  isCodeAccount,
  isOrganizationAccount,
  isOwnAccountOfPerson,
  isSharedAgentAccount,
  serviceAccountOwnerWord,
} from "../access/service-account-facts";
export { serviceAccountCredentials } from "./service-account-credentials";
export type {
  AuthenticatedServiceAccountCredential,
  NewServiceAccountOwner,
  ServiceAccountCredential,
  ServiceAccountCredentialKind,
  ServiceAccountCredentialOverview,
  ServiceAccountCredentialStatus,
  ServiceAccountKeyOwner,
} from "./service-account-credentials";
export { isServiceAccountOAuthAuthorityCurrent, oauthTokens } from "./oauth-tokens";
export type { AuthenticatedOAuthToken } from "./oauth-tokens";
export { webauthn } from "./webauthn";
export type { WebAuthnRp } from "./webauthn";

export { accountLifecycle } from "./account-lifecycle";
export type { AccountLifecycleService } from "./account-lifecycle";
export type { AccountLifecycleNotificationSender } from "./account-lifecycle/notification-sender";
export { lifecycleJobs } from "./account-lifecycle/scheduler";

export { settings } from "./settings/namespace";
export { loadCache, get, read, readStates, set, remove, getAll, SettingUnreadableError } from "./settings";
export type { SettingEntry, SettingRead, StoredSettingState } from "./settings";
export { SETTINGS, SETTINGS_MAP, registerSettings } from "./settings/defaults";
export { validateSettingValue, normalizeSettingValue, getSettingLabel } from "./settings/defaults";
export type { SettingDef, SettingKind, SettingOption } from "./settings/defaults";
export { renderTemplate } from "./settings/templates";
export { settingsService } from "./settings/app";
export type { SettingsService } from "./settings/app";
export { decryptSecret, encryptSecret, secrets } from "./secrets";

// Typed async API + cache-aside primitives.
export { coreSettings, createSettingsAPI } from "./settings/api";
export type { SettingsAPI } from "./settings/api";
export {
  readKey as settingsReadKey,
  writeKey as settingsWriteKey,
  deleteKey as settingsDeleteKey,
  bulkRead as settingsBulkRead,
  allKnownKeys as settingsAllKnownKeys,
  listLegacyKeys as settingsListLegacyKeys,
  deleteLegacyKeys as settingsDeleteLegacyKeys,
} from "./settings/store";
export type { LegacySettingRow } from "./settings/store";
export { loadSnapshot as loadSettingsSnapshot } from "./settings/snapshot";

export { weatherService } from "./weather";
export type { WeatherService, WeatherData, DailyForecast, CurrentWeather, HourlyForecast, WeatherIcon } from "./weather";
export { migrate as migrateWeather } from "./weather/migrate";
export { getFreeIpaConfig } from "./freeipa-config";
export type { FreeIpaConfig } from "./freeipa-config";
export {
  GotenbergRenderError,
  convertOfficeToPdf,
  MARKDOWN_PDF_MAX_CUSTOM_CSS_BYTES,
  MARKDOWN_PDF_TEMPLATE_IDS,
  MarkdownPdfError,
  buildMarkdownPdfHtml,
  buildPresetPdfHtml,
  getGotenbergConfig,
  attachPdfFiles,
  attachPdfFilesWithConfig,
  renderFacturXHtmlToPdf,
  renderFacturXHtmlToPdfWithConfig,
  mergePdfs,
  mergePdfsWithConfig,
  renderMarkdownToPdf,
  renderMarkdownToPdfWithConfig,
  renderHtmlToPdf,
  renderHtmlToPdfWithConfig,
  renderTemplatePdfPreview,
  testGotenberg,
  preparePdfImage,
  PDF_IMAGE_MAX_INPUT_BYTES,
  PDF_IMAGE_MAX_BOXES,
} from "./pdf";
export type {
  BuildPresetPdfHtmlInput,
  GotenbergConfig,
  AttachPdfFilesInput,
  RenderFacturXHtmlToPdfInput,
  GotenbergRenderErrorCode,
  MarkdownPdfErrorCode,
  MarkdownPdfTemplateId,
  MergePdfsInput,
  RenderMarkdownToPdfInput,
  RenderMarkdownToPdfOptions,
  RenderTemplatePdfPreviewInput,
  RenderTemplatePdfPreviewOptions,
  RenderHtmlToPdfInput,
  RenderHtmlToPdfOptions,
  RenderHtmlToPdfResult,
  TemplatePdfPreviewError,
  TemplatePdfPreviewPhase,
  TemplatePdfPreviewResult,
  PdfImageBox,
  PdfImageVariant,
  PdfImageErrorCode,
  PreparePdfImageInput,
  PreparePdfImageOptions,
  PreparePdfImageResult,
} from "./pdf";

export { createSyncOpsRoutes, SYNC_OPS_DEAD_LETTER_LIMIT } from "./sync-ops";
export type {
  SyncDeadLetterEntry,
  SyncDeadLetterKind,
  SyncDeadLetterStoreView,
  SyncOpsRoutes,
  SyncOpsRoutesDependencies,
  SyncScheduleView,
  SyncScheduleProblemView,
} from "./sync-ops";

export { latestTopicCursor } from "./topic-cursor";
export { isAccountAllowed, isAccountCategoryAllowed, readAccountCategoryPolicy } from "./account-category-policy";
export {
  AppApprovalError,
  appApproval,
  type AppDeviceAdministrator,
  type AppDeviceEnrollmentNotice,
  type AppApprovalConfig,
  type AppTerminalLogins,
  type AppTerminalLoginInput,
  readAppApprovalConfig,
} from "./app-approval";
export { PwaError, pwaDevices, type PwaDeviceAdministrator, type PwaDevicePairedNotice } from "./pwa-devices";
export { legalConsent } from "./legal-consent";

/** Core-owned app bar administration; service methods enforce administrator access. */
export { railShortcuts } from "./rail-shortcuts";

export type { WebVitalsOverview, WebVitalsQuery, WebVitalMetric, WebVitalName } from "./logging/web-vitals";

/** Write side of an account source; the calling application declares "accounts:source". */
export { accountSource } from "./account-source";
export { mail } from "./outgoing-mail";
export type {
  MailContent,
  MailContentContext,
  MailProfile,
  MailAttachment,
  MailMessage,
  MailFilter,
  MailRecord,
  MailStatus,
  MailPageParams,
  MailPage,
  MailAcceptance,
  MailEnqueueOptions,
  MailSendOptions,
  MailServiceError,
} from "../contracts/outgoing-mail";

export {
  NetworkTargetBlockedError,
  isNetworkTargetBlocked,
  pinnedNetworkLookup,
  resolvePublicNetworkAddresses,
  resolveAllowedNetworkAddresses,
} from "./network-security";
export type { NetworkLookup, PublicNetworkAddress } from "./network-security";

export { geoip } from "./geoip";
export { appDetails } from "./app-details";
export { appAdminFacts, type AppAdminFacts } from "./app-admin-facts";
export {
  knownBrowsers,
  KNOWN_BROWSER_LIMITS,
  SIGN_IN_METHODS,
  type SignInMethod,
  type NewBrowserSignInNotice,
  type NewBrowserSignInNotifier,
} from "./known-browsers";
export { LASTING_ACCESS_SIGN_IN_SECONDS, requireConfirmedBrowserSignIn } from "./session/recent";

export { deviceOffersApproval } from "./approvals/device";

/** Core-owned geo implementation; applications use geoClient from the server entry. */
export { coreGeo, createGeoService } from "./geo/service";
export { migrate as migrateGeo } from "./geo/migrate";

export { coreGeoMap, createGeoMapService } from "./geo/map";

export {
  AppAccessManagementError,
  appAccessGrantCounts,
  canManageAppAccess,
  readAppAccess,
  changeAppAccess,
  canRepairAppAccess,
  canReadAppAdministration,
  requireAppAccessManager,
  type AppAccessSnapshot,
} from "./app-access-management";

import { storage as platformStorage } from "./object-store";
/** @deprecated Import storage from @k2b/cloud. */
export const storage = platformStorage;
export type {
  ObjectStoreFile,
  ObjectUpload,
  ObjectVisibility,
  ObjectWriteData,
  ObjectWriteOptions,
  ObjectReadOptions,
  ObjectCopyOptions,
  ObjectWriteOutcome,
  ObjectWriteErrorCode,
  ObjectPresignOptions,
  ObjectListOptions,
  ObjectListResult,
  ObjectVerifyEntry,
  ObjectVerifyFinding,
  ObjectVerifyOptions,
  ObjectVerifyResult,
} from "./object-store";

export { links } from "./links";
export { previews, PreviewSourceChanged } from "./previews";
export type { PreviewSource, PreviewReader, PreviewReadResult, PreviewVariant } from "./previews";
export type { CreateLinkInput, CreatedLink, RedeemedLink, LinkOptions, PeekedLink, PeekLinkResult, RedeemLinkResult } from "./links";

export { type PurposeSecretRoots, purposeSecretCipher } from "./purpose-secrets";
