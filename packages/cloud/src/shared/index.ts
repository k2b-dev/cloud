// Cloud-specific shared utils (NOT in stdlib)

// The standalone editor owns the formula engine; Cloud preserves its existing shared API.
export type { ErrorCode, EvalContext, EvalError, EvalResult, EvalValue, ProgressValue } from "@k2b/editor/formula";
export {
  createProgressValue,
  evaluateFormula,
  evaluateTableCell,
  formatValue,
  isFormula,
  isTotalRow,
  parseProgressValue,
} from "@k2b/editor/formula";
// Re-export from stdlib for backward compatibility
// Prefer importing directly from @k2b/stdlib
export { dates, dates as calendar, encoding, fileIcons, gradients } from "@k2b/stdlib";
export {
  ACCOUNT_ACTION_NOTICE_SAMPLE,
  type AccountActionNoticeInput,
  AccountActionNoticeSchema,
  renderAccountActionNotice,
} from "./account-action-notice";
export * from "./account-display";
export * from "./account-session";
export { adminAuthorityErrorMessage } from "./admin-authority-messages";
export * from "./ai-costs";
export * from "./ai-models";
export * from "./ai-models";
export type { AiPromptContextInput, AiToolPromptHint } from "./ai-platform-prompt";
export {
  AI_LOCAL_CLIENT_DEFAULT_INSTRUCTIONS,
  AI_PLATFORM_PROMPT_TEMPLATE,
  aiPromptContext,
  renderAiPlatformPrompt,
} from "./ai-platform-prompt";
export type { AiChatQuotaSnapshot } from "./ai-quotas";
export * from "./ai-quotas";
export {
  AI_REQUEST_HEADERS_MAX,
  type AiExtraBodyIssue,
  type AiRequestHeaderIssue,
  aiExtraBodyIssues,
  aiRequestHeaderIssues,
} from "./ai-request-options";
export {
  AI_USAGE_RANGES,
  AI_USAGE_REASONS,
  AI_USAGE_VIEWS,
  type AiUsageQuery,
  AiUsageQuerySchema,
  type AiUsageRange,
  type AiUsageView,
  aiUsageHref,
  aiUsageSearchParams,
} from "./ai-usage";
export * from "./api-key-state";
export * from "./app-presentation";
export * from "./app-url";
export * from "./avatar-art";
export * from "./branding";
export { codePersonName, type SecretPerson, secretSetter } from "./code-people";
export { workflowEffectKey } from "./effect-key";
export { emailFooterWords } from "./email-footer";
export * from "./email-html";
export * from "./format";
export { type HistoryActorNames, historyActorLabel } from "./history-actor";
export type * from "./icons";
export { icons } from "./icons";
export * from "./locale";
export * from "./locale-preference";
export * from "./login-method";
export { markdown } from "./markdown";
export { markdownCalloutSanitizeOptions } from "./markdown/callout-sanitizer";
export type { MockCover, MockCoverIcon, MockCoverOptions, MockCoverTheme } from "./mock-cover";
export { createMockCover, createMockCoverSvg, parseDataUrl } from "./mock-cover";
export * from "./network-address";
export { type PreviewSourceKind, type PreviewVariant, previewSourceKind } from "./previews";
export { principalLabel } from "./principal-label";
export * from "./redirect";
export type { TemplateProblem } from "./template-placeholders";
export { fillTemplate, nestTemplateValues, templateProblem, templateProblemMessage } from "./template-placeholders";
export type { LiquidTemplateErrorReason, LiquidTemplateFilter, LiquidTemplateOptions } from "./template-rendering";
export {
  escapeTemplateOutput,
  LiquidTemplateError,
  liquidTemplateVariables,
  migrateLegacyMustacheTemplate,
  renderLiquidTemplate,
  validateLiquidTemplate,
} from "./template-rendering";
export * from "./theme";
export * from "./time";
