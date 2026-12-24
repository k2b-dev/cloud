import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { mailActivityEntry } from "../apps/cloud/services/mail/src/frontend/_components/mail-activity-presentation";
import { mailConversationUiMessages } from "../apps/cloud/services/mail/src/frontend/_components/mail-conversation-ui-messages";
import { mailEventsMessages } from "../apps/cloud/services/mail/src/frontend/_components/mail-events-messages";
import { presentMailEvents } from "../apps/cloud/services/mail/src/frontend/_components/mail-events-presentation";
import type { MailActivityEvent } from "../apps/cloud/services/mail/src/service/collaboration";
import { activityMessages, noteActivitySentences } from "../apps/cloud/services/notebooks/src/frontend/activity-messages";
import { overviewMessages } from "../apps/cloud/services/spaces/src/frontend/overview-messages";
import { registerSsrTestPlugin } from "../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "cloud-activity-sentences-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { Digest } = await import("../packages/ui/src/v2/components");
const { LocaleProvider } = await import("../packages/ui/src/intl/locale");
const NOW = "2026-11-12T15:31:00Z";
const actor = "Mira Lang";
const person = { id: "mira", displayName: actor, avatarHash: null };
const other = { id: "other", displayName: "Nora Berg", avatarHash: null };
const base: MailActivityEvent = {
  id: "1",
  action: "conversation.comment_created",
  actor: { kind: "user", ...person },
  conversationId: "conversation",
  conversationSubject: "Sommerfest",
  outcome: "confirmed",
  targetType: "conversation",
  targetId: "conversation",
  metadata: {},
  createdAt: NOW,
  assignees: null,
};
const mailVariants: Partial<MailActivityEvent>[] = [
  ...["draft.created", "draft.derived", "draft.discarded"].flatMap((action) => [{ action }, { action, conversationId: null }]),
  { action: "conversation.comment_created" },
  ...["reply", "forward", "new"].map((intent) => ({ action: "message.sent", metadata: { intent, result: "sent" } })),
  ...["failed", "unknown", "partial", "sent_copy_missing"].map((result) => ({ action: "message.sent", metadata: { result } })),
  ...["done", "needs_action"].map((workStatus) => ({
    action: "conversation.work_state_changed",
    metadata: { before: { workStatus: workStatus === "done" ? "needs_action" : "done" }, after: { workStatus } },
  })),
  { action: "conversation.local_tags_added", metadata: { addedTagIds: ["tag"] } },
  { action: "conversation.local_tags_updated" },
  { action: "conversation.unknown" },
  ...[
    { before: [], after: [person], idsBefore: [], idsAfter: ["mira"] },
    { before: [], after: [{ ...person, id: "me" }], idsBefore: [], idsAfter: ["me"] },
    { before: [], after: [other], idsBefore: [], idsAfter: ["other"] },
    { before: [person], after: [], idsBefore: ["mira"], idsAfter: [] },
    { before: [person], after: [other], idsBefore: ["mira", "other"], idsAfter: ["other"] },
  ].map((v) => ({
    action: "conversation.collaboration_updated",
    assignees: { before: v.before, after: v.after },
    metadata: { before: { assigneeUserIds: v.idsBefore }, after: { assigneeUserIds: v.idsAfter } },
  })),
];

test("Spaces, Notebooks and Mail render the action and its actor on separate timeline lines in DE and EN", () => {
  for (const locale of ["de", "en"]) {
    const samples: Array<[string, string]> = [];
    const spaces = overviewMessages.resolve([locale]).t;
    // Spaces splits the localized sentence around its emphasized object in the timeline.
    for (const [key, template] of Object.entries(spaces)) {
      if (!key.startsWith("activity") || typeof template !== "string" || !template.includes("{object}")) continue;
      const sentence = template.replace("{object}", "Sommerfest").replace("{from}", "Jonas Weber");
      expect(sentence, key).not.toMatch(/\{\w+\}/);
      samples.push([`Spaces/${key}`, sentence]);
    }
    for (const [key, value] of Object.entries(activityMessages.resolve([locale]).t))
      samples.push([`Notebooks/overview/${key}`, value({ target: "Plan", notebook: "Stadtpark", self: false, overview: true })]);
    for (const [key, value] of Object.entries(noteActivitySentences.resolve([locale]).t)) samples.push([`Notebooks/note/${key}`, value]);
    const mail = presentMailEvents(
      mailVariants.map((v, i) => ({ ...base, ...v, id: String(i) })),
      {
        locale,
        now: new Date(NOW),
        currentUserId: "me",
        dateConfig: { locale, timeZone: "UTC" },
        tagName: () => "Priorität",
      },
    );
    // Every sentence fragment in the event catalog must be exercised by a complete real presenter row.
    const exercised = new Set(mail.map((row) => row.before));
    for (const [key, value] of Object.entries(mailEventsMessages.resolve([locale]).t)) {
      if ((key.endsWith("Before") || key === "draftStartedNew" || key === "draftDiscardedNew") && typeof value === "string")
        expect(exercised.has(value), `Mail/${locale}/${key}`).toBe(true);
    }
    samples.push(...mail.map((row): [string, string] => [`Mail/events/${row.event.id}`, `${row.before}${row.subject ?? ""}${row.after}`]));
    // An assignment names each person once: the line below lists only assignees the sentence leaves out.
    for (const row of mail)
      for (const name of [actor, other.displayName])
        expect(row.detail?.includes(name) && `${row.before}${row.after}`.includes(name), `Mail/${locale}/${row.event.id}`).toBeFalsy();
    const conversation = mailConversationUiMessages.resolve([locale]).t;
    for (const [key, value] of Object.entries(conversation)) {
      if (key.startsWith("activity") && key !== "activityAnd" && typeof value === "string")
        samples.push([`Mail/conversation/${key}`, value]);
    }
    expect(
      Object.entries(conversation)
        .filter(([key, value]) => key.startsWith("activity") && typeof value === "function")
        .map(([key]) => key)
        .sort(),
    ).toEqual(["activityMarked", "activityRepeated"]);
    samples.push(["Mail/conversation/activityMarked", conversation.activityMarked({ status: "Erledigt" })]);
    samples.push(["Mail/conversation/activityRepeated", conversation.activityRepeated({ label: "Kommentar ergänzt", count: 2 })]);
    const render = (entry: { actor?: string; text: string }, timeline: boolean) => {
      const html = renderToString(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(Digest.Event, {
              timeline,
              entry: { at: NOW, time: "15:31", actor: entry.actor ?? null, text: entry.text },
            });
          },
        }),
      );
      let rendered = "";
      let metadata = "";
      new HTMLRewriter()
        .on(".k2-event .k2-row-l1", {
          text(chunk) {
            rendered += chunk.text;
          },
        })
        .on(".k2-event .k2-row-l2", {
          text(chunk) {
            metadata += chunk.text;
          },
        })
        .transform(html);
      return { html, rendered, metadata };
    };
    for (const [key, sentence] of samples) {
      const label = `${locale}/${key}`;
      expect(sentence.trim().length, label).toBeGreaterThan(0);
      expect(sentence.trim(), label).not.toMatch(/^(?:hat|hast|haben|has|have|had|he|she|they)\b|^[–—·-]/i);
      const { html, rendered, metadata } = render({ actor, text: sentence }, true);
      expect(rendered, label).toBe(sentence);
      expect(metadata, label).toBe(`${actor} · 15:31`);
      expect(render({ actor, text: sentence }, false).rendered, label).toBe(`${actor} · ${sentence}`);
      expect(html, label).not.toContain(" title=");
    }
    // Without an actor, the row names the automatic origin in the actor's place.
    const automatic = locale === "de" ? "Automatisch" : "Automatic";
    expect(render({ text: "Archived" }, true).metadata).toBe(`${automatic} · 15:31`);
    expect(render({ text: "Archived" }, false).rendered).toBe(`${automatic} · Archived`);
    expect(samples.length).toBeGreaterThan(100);
    const workflow = presentMailEvents(
      [{ ...base, actor: { kind: "workflow", id: null, displayName: "Importdienst", avatarHash: null } }],
      { locale, now: new Date(NOW), currentUserId: "me", dateConfig: { locale, timeZone: "UTC" }, tagName: () => undefined },
    );
    expect(workflow[0]?.actorLabel).toBe("Importdienst");
    expect(
      mailActivityEntry({ ...base, actor: { kind: "workflow", id: null, displayName: "Importdienst", avatarHash: null } }, locale).actor,
    ).toBe("Importdienst");
  }
});
