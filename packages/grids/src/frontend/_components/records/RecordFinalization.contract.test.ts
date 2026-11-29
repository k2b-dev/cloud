import { describe, expect, test } from "bun:test";

describe("record finalization UI contract", () => {
  test("keeps readiness, confirmation, and immutable state on the record detail surface", async () => {
    const source = await Bun.file(new URL("./RecordDetailPanel.tsx", import.meta.url)).text();

    expect(source).toContain(".finalization.$get");
    expect(source).toContain(".finalize.$post");
    expect(source).toContain(".finalization.request.$post");
    expect(source).toContain(".finalization.approve.$post");
    expect(source).toContain(".finalization.reject.$post");
    expect(source).toContain("json: { requestId, comment }");
    // the one problem under the record's head names a finalization that could not be checked, with its way out
    expect(source).toContain("title: page().finalizationUnavailable");
    expect(source).toContain("finalizationQueryEnabled() ? (finalizationQuery.error()?.message ?? null) : null");
    expect(source).toContain("t().refreshFinalization");
    expect(source).toContain("enabled: finalizationQueryEnabled");
    expect(source).toContain("finalizationQuery.stale()");
    expect(source).toContain("finalizationQuery.refreshing()");
    expect(source).toContain("onChanged={refreshAfterFinalizationMutation}");
    expect(source.match(/props\.onUpdated\(context\.rec\)/g)).toHaveLength(2);
    expect(source).toContain("disabled={resolutionLoading()}");
    expect(source).toContain('case "reviewRejected":');
    expect(source).toContain("title: t().finalizeRecordTitle");
    expect(source).toContain("t().finalizationLockDetail");
    expect(source).toContain("!rec.finalizedAt");
    // the head names the state: finalized, or a draft while finalization is on
    expect(source).toContain("? t().finalized");
    expect(source).toContain(": finalization()?.enabled");
    expect(source).toContain("record()?.id === result.originalRecordId");
    expect(source).toContain("createCorrectionMut.abort()");
    expect(source).toContain('intent === "cancellation" ? t().createCancellationDraft : t().createCorrectionDraft');
    expect(source).toContain("if (!confirmed || disposed) return");
    expect(source).toContain("current.id !== rec.id");
    expect(source).toContain("currentLauncher.updatedAt !== launcher.updatedAt");
    expect(source).toContain("currentLauncher.workflowRevision !== launcher.workflowRevision");
    expect(source).toContain('sharedRecordActionIntent() === "cancellation"');
    expect(source).toContain("t().createLinkedDraftConfirm");
    expect(source).toContain("onCleanup(() =>");
  });

  test("keeps activation next to Durable History with shared feedback and confirmation", async () => {
    const settingsSource = await Bun.file(new URL("../dialogs/TableAdminDialogs.tsx", import.meta.url)).text();
    const dialogSource = await Bun.file(new URL("../dialogs/HistoryProtectionDialog.tsx", import.meta.url)).text();

    expect(settingsSource).toContain("title={t().dataIntegrity}");
    expect(settingsSource).toContain("<DetailPanel.Action");
    expect(settingsSource).toContain("title={t().historyProtection}");
    expect(settingsSource).not.toContain(".finalization.$get");
    expect(settingsSource).not.toContain('["durable-history"].$get');
    expect(dialogSource).toContain("query.create");
    expect(dialogSource).toContain("Promise.all");
    expect(dialogSource).not.toContain("onMount");
    expect(dialogSource).not.toContain("setHistoryStatus");
    expect(dialogSource).not.toContain("setFinalizationStatus");
    expect(dialogSource).toContain("<NoticeCard");
    expect(dialogSource).toContain("title={t().historyIntro}");
    expect(dialogSource).toContain("t().historyOn");
    expect(dialogSource).toContain("<InlineGuidance");
    expect(dialogSource).toContain("title={t().durableHistory}");
    expect(dialogSource).toContain("title={t().recordFinalization}");
    expect(dialogSource).toContain(".finalization.enable.$post");
    expect(dialogSource).toContain("json:");
    expect(dialogSource).toContain('mode: "fourEyes", approverGroupId: approverGroup()!.id');
    expect(dialogSource).toContain(".finalization.disable.$post");
    expect(dialogSource).toContain(".finalization.policy.$put");
    expect(dialogSource).toContain("<Select");
    expect(dialogSource).toContain("description: t().directDetail");
    expect(dialogSource).toContain("description: t().fourEyesDetail");
    expect(dialogSource).toContain('types={["group"]}');
    expect(dialogSource).toContain('title: operation === "enable" ? t().enableFinalizationQuestion : t().disableFinalizationQuestion');
  });

  test("does not expose finalized Custom App records as editable", async () => {
    const source = await Bun.file(new URL("../../custom-app/RecordDetails.island.tsx", import.meta.url)).text();

    expect(source).toContain("!record().finalizedAt");
    expect(source).toContain("canWrite={editableFieldIds.has(field.id) && !record().finalizedAt}");
  });

  test("shows a calm Draft or Finalized status only for opted-in live records", async () => {
    const source = await Bun.file(new URL("./RecordReadView.tsx", import.meta.url)).text();

    expect(source).toContain('mode() === "live" && props.showFinalizationStatus');
    expect(source).toContain("props.record.finalizedAt ? t().finalized : t().finalizationDraft");
  });
});
