import { APP_REGISTRY_TTL_MS, listApps, watchAppRegistry } from "@k2b/cloud";
import { registerAiTurnAbortHandler } from "@k2b/cloud/ai/runtime";
import { getGeoIp } from "@k2b/cloud/server/request-context";
import { deviceOffersApproval, logger, startRuntimeInterval, superviseRuntimeTask } from "@k2b/cloud/services";
import { refreshBuiltAvatarHashes } from "@k2b/cloud/services/accounts/avatar";
import { startAppCatalogMaintenance } from "@k2b/cloud/services/app-catalogs";
import { startAppEventBroker } from "@k2b/cloud/services/app-events";
import { outgoingMailAllowlist } from "@k2b/cloud/services/outgoing-mail/resolve-host";
import { checkWakeupChatBudget, settleCodeChatTurn, sweepCodeChatTurnBudgets } from "./ai-chat-budget";
import { validateQueuedChatStart } from "./ai-chat-queue";
import { beforeCoreChatTurn } from "./ai-chat-turn";
import { codeActivationCleanupOutbox, codeActivationOutbox } from "./code/activation-maintenance";
import { createCodeAuthoringChatTools } from "./code/chat-tools";
import { codeDatabaseRetentionRuntime } from "./code/database-retention-runtime";
import { codeDeletionOutbox, codeOwnerDeletedOutbox } from "./code/lifecycle";
import { createCodePageReportNotificationOutbox } from "./code/page-reports";
import { codePolicyPauseOutbox } from "./code/policy-outbox";
import { startCodeRunRetention } from "./code/retention";
import { createCodeReviewChatOutboxes, finishCodeReviewRevision } from "./code/review-chat";
import { stopCodeReviewTurn } from "./code/review-chat-state";
import { createCodeReviewNotificationOutbox } from "./code/review-notifications";
import { startCodeScheduling } from "./code/scheduling-runtime";
import { startCodeVersionApprovals } from "./code/versions";
import { migrate as migrateAppEvents } from "./migrate/core/app-events";
import { buildCodeRunIndexesInBackground, migrate as migrateCode } from "./migrate/core/code";
import { migrate as migrateCodeActivation } from "./migrate/core/code-activation";
import { migrate as migrateCodeChatDrafts } from "./migrate/core/code-chat-drafts";
import { migrate as migrateCodeJobs } from "./migrate/core/code-jobs";
import { migrate as migrateCodeLifecycle } from "./migrate/core/code-lifecycle";
import { migrate as migrateCodeLive } from "./migrate/core/code-live";
import { migrate as migrateCodePageReports } from "./migrate/core/code-page-reports";
import { migrate as migrateCodePolicy } from "./migrate/core/code-policy";
import { migrate as migrateCodeScheduling } from "./migrate/core/code-scheduling";
import { migrate as migrateCodeSecrets } from "./migrate/core/code-secrets";
import { migrate as migrateCodeVersions } from "./migrate/core/code-versions";
/**
 * Core-specific lifecycle helpers.
 * Migrations, background jobs — nothing generic here.
 */

import { aiMaintenanceJobs, appSkillsRegistryState, migrateCloudAi, reconcileAppSkills } from "@k2b/cloud/ai";
import { startAiRuntime } from "@k2b/cloud/ai/runtime";
import { migrateCloudCapabilities, startCapabilityExecutionMaintenance } from "@k2b/cloud/capabilities/store";
import {
  browserNotifications,
  lifecycleJobs,
  migrateGeo,
  migrateWeather,
  startMandateMaintenance,
  startNotificationRuntime,
  stopNotificationRuntime,
} from "@k2b/cloud/services";
import { appApproval } from "@k2b/cloud/services/app-approval";
import { drain as drainDeferredAuthRequests } from "@k2b/cloud/services/auth-flows/deferred";
import { initializeIdentityAuthority, startAppWorkloadBroker, startIdentityKeyMaintenance } from "@k2b/cloud/services/identity";
import { startOutgoingMailRuntime, stopOutgoingMailRuntime } from "@k2b/cloud/services/outgoing-mail/runtime";
import { startWorkflowEventRetention } from "@k2b/cloud/workflows/store";
import type { createAiNotificationService } from "./ai-notifications";
import { appApprovalRuntime } from "./app-approval-runtime";
import { rememberApps } from "./known-apps";
import { migrateAccountAdmins } from "./migrate/core/account-admins";
import { migrateAccountSourceGroups } from "./migrate/core/account-source-groups";
import { migrateAccountSourceIsolation } from "./migrate/core/account-source-isolation";
import { migrateAccountSourceMemberships } from "./migrate/core/account-source-memberships";
import { migrateAccountSourceOperations } from "./migrate/core/account-source-operations";
import { migrateAccountSourceRequests } from "./migrate/core/account-source-requests";
import { migrateAccountSourceReservations } from "./migrate/core/account-source-reservations";
import { migrateAccountSourceSwitch } from "./migrate/core/account-source-switch";
import { migrateAccountSourceSwitchTickets } from "./migrate/core/account-source-switch-tickets";
import { migrateAccountSourceTickets } from "./migrate/core/account-source-tickets";
import { migrateAccountSourceWrites } from "./migrate/core/account-source-writes";
import { migrate as migrateAnnouncements } from "./migrate/core/announcements";
import { migrate as migrateAppApproval } from "./migrate/core/app-approval";
import { migrate as migrateAppDomains } from "./migrate/core/app-domains";
import { migrate as migrateAudit } from "./migrate/core/audit";
import { migrate as migrateAuth } from "./migrate/core/auth";
import { migrate as migrateDeviceTrust } from "./migrate/core/device-trust";
import { migrate as migrateEvents } from "./migrate/core/events";
import { migrate as migrateExtensions } from "./migrate/core/extensions";
import { migrate as migrateFileChooserPlaces } from "./migrate/core/file-chooser-places";
import { migrate as migrateGeoIp } from "./migrate/core/geoip";
import { migrateKnownApps } from "./migrate/core/known-apps";
import { migrate as migrateLogging } from "./migrate/core/logging";
import { migrate as migrateNotifications } from "./migrate/core/notifications";
import { migrate as migrateOutgoingMail } from "./migrate/core/outgoing-mail";
import { migrate as migratePanelContextConsent } from "./migrate/core/panel-context-consent";
import { migratePasskeyRpIds } from "./migrate/core/passkey-rp";
import { migratePersonalGroupHistory, startPersonalGroupHistory } from "./migrate/core/personal-group-history";
import { migrate as migratePwa } from "./migrate/core/pwa";
import { migrate as migrateRailPreferences } from "./migrate/core/rail-preferences";
import { migrate as migrateRailShortcuts } from "./migrate/core/rail-shortcuts";
import { migrate as removeCapabilitiesApp } from "./migrate/core/remove-capabilities-app";
import { migrate as removeFaqApp } from "./migrate/core/remove-faq-app";
import { migrate as removeHelpSchema } from "./migrate/core/remove-help-schema";
import { migrate as removeIpaHostsApp } from "./migrate/core/remove-ipa-hosts-app";
import { migrate as migrateRoomAccessEvents } from "./migrate/core/room-access-events";
import { migrate as migrateScreenPreferences } from "./migrate/core/screen-preferences";
import { migrate as migrateSearchRecent } from "./migrate/core/search-recent";
import { migrate as migrateSettings } from "./migrate/core/settings";
import { migrate as migrateStorageBuckets } from "./migrate/core/storage-buckets";
import { migrate as migrateWorkflows } from "./migrate/core/workflows";
import type { CoreNotificationSender } from "./notifications";
import { outgoingMailBounceRuntime } from "./outgoing-mail-bounces/runtime";
import { retireChatTaskSchedules } from "./retired-chat-routines";

let stopAppWorkloadBroker: (() => Promise<void>) | undefined;
let stopAppEventBroker: (() => Promise<void>) | undefined;
let stopPersonalGroupHistory: (() => Promise<void>) | undefined;
let stopCloudAiRuntime: (() => void) | null = null;
let stopAppCatalogMaintenance: (() => Promise<void>) | undefined;

let stopIdentityMaintenance: (() => void) | null = null;
let stopMandateMaintenance: (() => void) | null = null;
let stopCapabilityExecutionMaintenance: (() => void) | null = null;
let stopCodeVersionApprovals: (() => void) | undefined;
let stopCodeScheduling: (() => Promise<void>) | undefined;
let retiredChatCleanup: ReturnType<typeof startRuntimeInterval> | undefined;
let stopCodeRunRetention: (() => Promise<void>) | undefined;
let stopWorkflowEventRetention: (() => void) | null = null;

let appSkillsAbort: AbortController | null = null;
let appSkillsTask: Promise<void> | null = null;
// Every heartbeat renews a registry entry and fires a change. Reconcile only when what app Skills depend on changed,
// or while an advertised catalog is still being published. Another Core replica can apply an older registry snapshot
// after this one did, so a full pass also runs once per registry TTL, the time Cloud already takes to notice a
// stopped app.
let appliedAppSkillsState: string | null = null;
let appliedAppSkillsAt = 0;
const refreshAppSkills = async (): Promise<void> => {
  try {
    const apps = await listApps();
    await rememberApps(apps);
    const state = appSkillsRegistryState(apps);
    if (state === appliedAppSkillsState && Date.now() - appliedAppSkillsAt < APP_REGISTRY_TTL_MS) return;
    const startedAt = Date.now();
    appliedAppSkillsState = (await reconcileAppSkills(apps)) ? state : null;
    appliedAppSkillsAt = startedAt;
  } catch (error) {
    appliedAppSkillsState = null;
    logger("core:app-skills").error("App skill reconciliation failed", { error: error instanceof Error ? error.message : String(error) });
  }
};
const startAppSkillsWatcher = async (): Promise<void> => {
  if (appSkillsTask) return;
  await refreshAppSkills();
  appSkillsAbort = new AbortController();
  // runtime-timer: registry watcher for app skills that requests read.
  appSkillsTask = superviseRuntimeTask({
    name: "App skills watcher",
    signal: appSkillsAbort.signal,
    run: (signal) => watchAppRegistry({ signal, onChange: refreshAppSkills }),
    onError: ({ error, failureCount, retryInMs }) =>
      logger("core:app-skills").error("App skills watcher failed; restarting", {
        error: error instanceof Error ? error.message : String(error),
        failureCount,
        retryInMs,
      }),
  });
};
const stopAppSkillsWatcher = async (): Promise<void> => {
  appSkillsAbort?.abort();
  await appSkillsTask?.catch(() => undefined);
  appSkillsAbort = null;
  appSkillsTask = null;
  appliedAppSkillsState = null;
};

/** Run all core database migrations (auth, notifications, settings, logging). */
export const runCoreSetup = async (): Promise<void> => {
  const steps = [
    { name: "extensions", run: migrateExtensions },
    { name: "auth", run: migrateAuth },
    { name: "code", run: migrateCode },
    { name: "code-policy", run: migrateCodePolicy },
    { name: "code-versions", run: migrateCodeVersions },
    { name: "code-page-reports", run: migrateCodePageReports },
    { name: "code-chat-drafts", run: migrateCodeChatDrafts },
    { name: "code-scheduling", run: migrateCodeScheduling },
    { name: "code-jobs", run: migrateCodeJobs },
    { name: "code-activation", run: migrateCodeActivation },
    { name: "code-secrets", run: migrateCodeSecrets },
    { name: "known-apps", run: migrateKnownApps },
    { name: "avatar-hashes", run: () => refreshBuiltAvatarHashes() },
    { name: "rail-preferences", run: migrateRailPreferences },
    { name: "panel-context-consent", run: migratePanelContextConsent },
    { name: "file-chooser-places", run: migrateFileChooserPlaces },
    { name: "search-recent", run: migrateSearchRecent },
    { name: "rail-shortcuts", run: migrateRailShortcuts },
    { name: "screen-preferences", run: migrateScreenPreferences },
    { name: "app-approval", run: migrateAppApproval },
    { name: "pwa", run: migratePwa },
    { name: "device-trust", run: migrateDeviceTrust },
    { name: "audit", run: migrateAudit },
    { name: "personal-group-history", run: migratePersonalGroupHistory },
    { name: "geoip", run: migrateGeoIp },
    { name: "announcements", run: migrateAnnouncements },
    { name: "notifications", run: migrateNotifications },
    { name: "settings", run: migrateSettings },
    { name: "passkey-rp", run: migratePasskeyRpIds },
    { name: "account-admins", run: migrateAccountAdmins },
    { name: "account-source-writes", run: migrateAccountSourceWrites },
    { name: "account-source-reservations", run: migrateAccountSourceReservations },
    { name: "account-source-tickets", run: migrateAccountSourceTickets },
    { name: "account-source-groups", run: migrateAccountSourceGroups },
    { name: "account-source-memberships", run: migrateAccountSourceMemberships },
    { name: "account-source-isolation", run: migrateAccountSourceIsolation },
    { name: "account-source-switch", run: migrateAccountSourceSwitch },
    { name: "account-source-operations", run: migrateAccountSourceOperations },
    { name: "account-source-switch-tickets", run: migrateAccountSourceSwitchTickets },
    { name: "account-source-requests", run: migrateAccountSourceRequests },
    { name: "storage-buckets", run: migrateStorageBuckets },
    { name: "app-domains", run: migrateAppDomains },
    { name: "outgoing-mail", run: migrateOutgoingMail },
    { name: "logging", run: migrateLogging },
    { name: "workflows", run: migrateWorkflows },
    { name: "events", run: migrateEvents },
    { name: "code-live", run: migrateCodeLive },
    { name: "code-lifecycle", run: migrateCodeLifecycle },
    { name: "room-access-events", run: migrateRoomAccessEvents },
    { name: "app-events", run: migrateAppEvents },
    { name: "weather", run: migrateWeather },
    { name: "geo", run: migrateGeo },
    { name: "capabilities", run: migrateCloudCapabilities },
    { name: "ai", run: migrateCloudAi },
    { name: "remove-capabilities-app", run: removeCapabilitiesApp },
    { name: "remove-faq-app", run: removeFaqApp },
    { name: "remove-help-schema", run: removeHelpSchema },
    { name: "remove-ipa-hosts-app", run: removeIpaHostsApp },
  ];
  for (const step of steps) {
    console.log(`[setup] core:${step.name}`);
    await step.run();
  }
  // After every step that changes code.runs: a build beside their table locks deadlocks. Startup never waits for it.
  void buildCodeRunIndexesInBackground();
};

let codeReviewChats: ReturnType<typeof createCodeReviewChatOutboxes> = [];
let stopCodeReviewAbort: (() => void) | undefined;
let codeReviewNotices: ReturnType<typeof createCodeReviewNotificationOutbox> | undefined;
let codePageReportNotices: ReturnType<typeof createCodePageReportNotificationOutbox> | undefined;
/** Start core background services (account lifecycle jobs). */
export const startCoreServices = async (
  notificationSender: CoreNotificationSender,
  aiNotifications: ReturnType<typeof createAiNotificationService>,
): Promise<void> => {
  void getGeoIp().refresh();
  await outgoingMailAllowlist();
  try {
    stopCodeVersionApprovals = startCodeVersionApprovals();
    codeReviewNotices = createCodeReviewNotificationOutbox(notificationSender);
    codeReviewNotices.start();
    codeReviewChats = createCodeReviewChatOutboxes();
    for (const outbox of codeReviewChats) outbox.start();
    stopCodeReviewAbort = registerAiTurnAbortHandler(stopCodeReviewTurn);
    codePageReportNotices = createCodePageReportNotificationOutbox(notificationSender);
    codePageReportNotices.start();
    await initializeIdentityAuthority();
    stopAppWorkloadBroker = await startAppWorkloadBroker();
    stopAppEventBroker = await startAppEventBroker();
    stopAppCatalogMaintenance = startAppCatalogMaintenance();
    await startAppSkillsWatcher();
    stopIdentityMaintenance = startIdentityKeyMaintenance();
    stopMandateMaintenance = startMandateMaintenance();
    stopCapabilityExecutionMaintenance = startCapabilityExecutionMaintenance();
    stopWorkflowEventRetention = startWorkflowEventRetention();
    stopCodeRunRetention = startCodeRunRetention();
    codePolicyPauseOutbox.start();
    stopCodeScheduling = await startCodeScheduling();
    await codeDatabaseRetentionRuntime.start(notificationSender);
    codeActivationOutbox.start();
    codeActivationCleanupOutbox.start();
    codeOwnerDeletedOutbox.start();
    codeDeletionOutbox.start();
    await browserNotifications.start();
    await aiNotifications.start();
    retiredChatCleanup = startRuntimeInterval({
      intervalMs: 60_000,
      run: (signal) => retireChatTaskSchedules(undefined, signal),
      onError: (error) =>
        logger("core:retired-chat-routines").error("Retired chat schedule cleanup failed; retrying", {
          error: error instanceof Error ? error.message : String(error),
        }),
    });
    stopCloudAiRuntime = startAiRuntime({
      tools: createCodeAuthoringChatTools(),
      validateQueuedChatStart,
      beforeChatTurn: beforeCoreChatTurn,
      onSweep: sweepCodeChatTurnBudgets,
      onApprovalRequested: async ({ approvalId }) => {
        const [notice] = await Promise.allSettled([
          aiNotifications.notifyApprovalWaiting(approvalId),
          deviceOffersApproval(approvalId)
            .then((offered) => (offered ? appApproval.wakeForAction(approvalId) : undefined))
            .catch((error) => {
              logger("core:app-approval").warn("App action push eligibility check failed", {
                approvalId,
                error: error instanceof Error ? error.message : "Eligibility unavailable",
              });
            }),
        ]);
        if (notice.status === "rejected") throw notice.reason;
      },
      onTurnFinalized: async ({ turnId, status, kind }) => {
        const tasks = [
          ...(status === "completed" && kind === "chat"
            ? [{ name: "completion notification", run: () => aiNotifications.notifyTurnCompleted(turnId) }]
            : []),
          { name: "Code review finalization", run: () => finishCodeReviewRevision(turnId, status) },
          { name: "Code chat budget settlement", run: () => settleCodeChatTurn(turnId) },
        ];
        const results = await Promise.allSettled(tasks.map((task) => task.run()));
        for (const [index, result] of results.entries())
          if (result.status === "rejected")
            logger("core:ai").warn("Turn finalization callback failed", {
              turnId,
              task: tasks[index]!.name,
              error: result.reason instanceof Error ? result.reason.message : String(result.reason),
            });
      },
    });
    await aiMaintenanceJobs.start({ wakeupBudget: checkWakeupChatBudget });
    await startOutgoingMailRuntime();
    await outgoingMailBounceRuntime.start();
    await startNotificationRuntime();
    await appApprovalRuntime.start(notificationSender);
    await lifecycleJobs.start({ notificationSender });
    stopPersonalGroupHistory = startPersonalGroupHistory();
  } catch (error) {
    await stopAppWorkloadBroker?.();
    stopAppWorkloadBroker = undefined;
    await stopAppEventBroker?.();
    stopAppEventBroker = undefined;
    await stopPersonalGroupHistory?.();
    stopPersonalGroupHistory = undefined;
    await stopAppSkillsWatcher();
    await stopAppCatalogMaintenance?.();
    stopAppCatalogMaintenance = undefined;
    stopIdentityMaintenance?.();
    stopIdentityMaintenance = null;
    stopMandateMaintenance?.();
    stopMandateMaintenance = null;
    stopCapabilityExecutionMaintenance?.();
    stopCapabilityExecutionMaintenance = null;
    stopCodeVersionApprovals?.();
    stopCodeVersionApprovals = undefined;
    await stopCodeScheduling?.();
    stopCodeScheduling = undefined;
    await retiredChatCleanup?.stop();
    retiredChatCleanup = undefined;
    await codePolicyPauseOutbox.stop();
    await codeActivationOutbox.stop();
    await codeActivationCleanupOutbox.stop();
    await codeOwnerDeletedOutbox.stop();
    await codeReviewNotices?.stop();
    await Promise.all(codeReviewChats.map((outbox) => outbox.stop()));
    stopCodeReviewAbort?.();
    stopCodeReviewAbort = undefined;
    await codePageReportNotices?.stop();
    await codeDatabaseRetentionRuntime.stop();
    await codeDeletionOutbox.stop();
    await stopCodeRunRetention?.();
    stopCodeRunRetention = undefined;
    stopWorkflowEventRetention?.();
    stopWorkflowEventRetention = null;
    stopCloudAiRuntime?.();
    stopCloudAiRuntime = null;
    await Promise.allSettled([
      aiMaintenanceJobs.stop(),
      aiNotifications.stop(),
      lifecycleJobs.stop(),
      appApprovalRuntime.stop(),
      stopNotificationRuntime(),
      stopOutgoingMailRuntime(),
      outgoingMailBounceRuntime.stop(),
    ]);
    browserNotifications.stop();
    throw error;
  }
};

/** Stop core background services. */
export const stopCoreServices = async (aiNotifications?: ReturnType<typeof createAiNotificationService>): Promise<void> => {
  try {
    // Sign-in and reset requests already answered must reach the notification store before it stops.
    await drainDeferredAuthRequests();
    await stopAppWorkloadBroker?.();
    stopAppWorkloadBroker = undefined;
    await stopAppEventBroker?.();
    stopAppEventBroker = undefined;
    await stopPersonalGroupHistory?.();
    stopPersonalGroupHistory = undefined;
    await stopAppSkillsWatcher();
    await stopAppCatalogMaintenance?.();
    stopAppCatalogMaintenance = undefined;
    stopIdentityMaintenance?.();
    stopIdentityMaintenance = null;
    stopMandateMaintenance?.();
    stopMandateMaintenance = null;
    stopCapabilityExecutionMaintenance?.();
    stopCapabilityExecutionMaintenance = null;
    stopCodeVersionApprovals?.();
    stopCodeVersionApprovals = undefined;
    await stopCodeScheduling?.();
    stopCodeScheduling = undefined;
    await retiredChatCleanup?.stop();
    retiredChatCleanup = undefined;
    await codePolicyPauseOutbox.stop();
    await codeActivationOutbox.stop();
    await codeActivationCleanupOutbox.stop();
    await codeOwnerDeletedOutbox.stop();
    await codeReviewNotices?.stop();
    await Promise.all(codeReviewChats.map((outbox) => outbox.stop()));
    stopCodeReviewAbort?.();
    stopCodeReviewAbort = undefined;
    await codePageReportNotices?.stop();
    await codeDatabaseRetentionRuntime.stop();
    await codeDeletionOutbox.stop();
    await stopCodeRunRetention?.();
    stopCodeRunRetention = undefined;
    stopWorkflowEventRetention?.();
    stopWorkflowEventRetention = null;
    await Promise.all([lifecycleJobs.stop(), appApprovalRuntime.stop()]);
  } finally {
    try {
      await Promise.all([stopNotificationRuntime(), stopOutgoingMailRuntime(), outgoingMailBounceRuntime.stop()]);
    } finally {
      try {
        stopCloudAiRuntime?.();
        stopCloudAiRuntime = null;
        await Promise.allSettled([aiMaintenanceJobs.stop(), aiNotifications?.stop()]);
      } finally {
        browserNotifications.stop();
      }
    }
  }
};

/** Boot the full core runtime: setup, start services, register shutdown hooks. */
export const bootRuntime = async (options: {
  runtime: unknown;
  skipSetup: boolean;
  notificationSender: CoreNotificationSender;
  aiNotifications: ReturnType<typeof createAiNotificationService>;
  shutdownTimeoutMs?: number;
  onShutdown?: () => Promise<void>;
}): Promise<void> => {
  if (!options.skipSetup) {
    await runCoreSetup();
  }
  await startCoreServices(options.notificationSender, options.aiNotifications);

  const shutdown = async () => {
    console.log("[shutdown] stopping core services…");
    await stopCoreServices(options.aiNotifications);
    if (options.onShutdown) await options.onShutdown();
    process.exit(0);
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
};
