import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { accountsMessages } from "../messages";
import { actionLabel, actionOptions } from "./audit-labels";

describe("localized audit labels", () => {
  test("uses the German catalog for regional German locales", () => {
    const { t } = accountsMessages.resolve(["de-CH"]);

    expect(actionLabel("accounts.user.create", t)).toBe("Benutzer erstellen");
    expect(actionLabel("accounts.user.reactivate", t)).toBe("FreeIPA-Konto reaktivieren");
    expect(actionLabel("agent.manager.add", t)).toBe("Verwalten an einem Agenten geben");
    expect(actionOptions(t).map((section) => section.label)).toEqual([
      "Benutzer",
      "Gruppen",
      "Anfragen",
      "Agenten",
      "API Keys",
      "Assistant-Freigaben",
    ]);
  });

  test.each([
    ["en", "Assistant approvals", "Remember Assistant approval", "Revoke Assistant approval", "remembered approval"],
    ["de", "Assistant-Freigaben", "Assistant-Freigabe merken", "Assistant-Freigabe entziehen", "Gemerkte Freigabe"],
  ])("labels remembered approvals in %s", (locale, section, remember, revoke, target) => {
    const { t } = accountsMessages.resolve([locale]);
    expect(actionLabel("ai.approval.remember", t)).toBe(remember);
    expect(actionLabel("ai.approval.revoke", t)).toBe(revoke);
    expect(t.approvalTarget).toBe(target);
    const sections = actionOptions(t);
    expect(sections.at(-2)?.options.map((option) => option.value)).toEqual([
      "service_account_credential.create",
      "service_account_credential.replace",
      "service_account_credential.revoke",
      "service_account.create",
      "service_account.update",
      "service_account.avatar.update",
      "service_account.avatar.clear",
      "service_account.access.set",
      "service_account.access.remove",
      "service_account.disable",
      "service_account.delete",
      "service_account_credential.authenticate",
    ]);
    expect(sections.at(-1)).toEqual({
      label: section,
      options: [
        { value: "ai.approval.remember", label: remember, icon: "ti ti-checks" },
        { value: "ai.approval.revoke", label: revoke, icon: "ti ti-circle-x" },
      ],
    });
  });

  test("every action that the services for accounts and keys write has a name", async () => {
    const services = resolve(import.meta.dir, "../../../../../../../packages/cloud/src/services");
    const written = new Set<string>();
    for (const file of new Bun.Glob("{service-account,object-service-account}*.ts").scanSync(services)) {
      if (file.includes(".test.")) continue;
      const source = await Bun.file(join(services, file)).text();
      for (const [, action] of source.matchAll(/"(service_account(?:_credential)?\.[a-z_.]+)"/g)) written.add(action!);
    }
    expect([...written]).toEqual(expect.arrayContaining(["service_account.disable", "service_account.access.set"]));
    for (const locale of ["en", "de"]) {
      const { t } = accountsMessages.resolve([locale]);
      expect([...written].filter((action) => actionLabel(action, t) === action)).toEqual([]);
    }
  });

  test("keeps unknown audit action codes unchanged", () => {
    const { t } = accountsMessages.resolve(["de"]);

    expect(actionLabel("external.provider.action", t)).toBe("external.provider.action");
  });
});
