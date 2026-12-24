import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { selectHtml } from "../../../../../../../tests/fixtures/select-html";
import type { MailFolderView } from "../../service/messages";

const root = mkdtempSync(join(tmpdir(), "mail-sidebar-render-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: MailSidebar } = await import("./MailSidebar.tsx");

const { mailSidebarFixture, openMailboxFixture } = await import("./mail-sidebar.fixture");
const sidebar = (overrides: Partial<Parameters<typeof MailSidebar>[0]> = {}) => createComponent(MailSidebar, mailSidebarFixture(overrides));
const renderSidebar = (overrides: Partial<Parameters<typeof MailSidebar>[0]> = {}) => renderToString(() => sidebar(overrides));

const { createMailboxPreferences } = await import("./mail-mailbox-preferences");
const folder = (id: string, name: string, role: string, total: number, unread: number): MailFolderView => ({
  id,
  parentId: null,
  name,
  role,
  providerRole: role,
  configuredRole: null,
  selectable: true,
  display: "everywhere",
  effectiveDisplay: "everywhere",
  displayInheritedFromFolderId: null,
  displayNeutral: false,
  namespaceKinds: ["personal"],
  discoveryState: "active",
  missingSince: null,
  syncStatus: "current",
  total,
  unread,
});

describe("Mail sidebar", () => {
  test("Mail's page without a mailbox and a mailbox list the same mailboxes in pin order, with no Focus entry", async () => {
    const render = (open: boolean) =>
      renderSidebar({
        mailboxes: [
          { id: "Box002", name: "Sales", health: "active", healthReason: null, receivingAddress: null },
          { id: "Box001", name: "Support", health: "active", healthReason: null, receivingAddress: null },
        ],
        open: open ? openMailboxFixture() : null,
        preferences: createMailboxPreferences({ pinnedMailboxIds: ["Box001"], hiddenMailboxIds: [] }),
      });
    const landing = render(false);
    const mailbox = render(true);
    const rows = async (html: string) => (await selectHtml(html, "[data-mailbox]")).map((row) => row.attributes["data-mailbox"]);
    expect(await rows(landing)).toEqual(["Box001", "Box002"]);
    expect(await rows(mailbox)).toEqual(await rows(landing));
    expect(await selectHtml(landing, '[role="group"][aria-label="Folders of Support"]')).toHaveLength(0);
    expect(await selectHtml(mailbox, ".mail-sidebar-folders")).toHaveLength(1);
    expect((await selectHtml(mailbox, '[data-mailbox="Box001"] a'))[0]?.attributes["aria-current"]).toBe("page");
    for (const html of [landing, mailbox]) expect(await selectHtml(html, 'a[href="/app/mail"]')).toHaveLength(0);
  });

  test("the open mailbox and its full folder tree share one section while stacked rows stay direct rows", async () => {
    const html = renderSidebar({
      open: openMailboxFixture({ folders: [folder("Inbox1", "Inbox", "inbox", 20, 5), folder("Cust01", "Customers", "other", 9, 4)] }),
    });
    const group = ".mail-sidebar-mailbox-group.is-open";
    expect(await selectHtml(html, group)).toHaveLength(1);
    expect(await selectHtml(html, `${group} [data-mailbox="Box001"]`)).toHaveLength(1);
    expect(await selectHtml(html, `${group} .mail-sidebar-folders`)).toHaveLength(1);
    for (const id of ["Inbox1", "Cust01"])
      expect(await selectHtml(html, `${group} a[href="/app/mail/Box001?folder=${id}"]`)).toHaveLength(1);
    const stacked = renderSidebar({ mobile: "stacked", open: null });
    expect(await selectHtml(stacked, ".mail-sidebar-mailbox-group")).toHaveLength(0);
    expect(await selectHtml(stacked, ".k2b-app-workspace__sidebar-section-content > [data-mailbox]")).not.toHaveLength(0);
  });

  test("phone title navigation lists places, hidden mailboxes, New mailbox and Deleted mailboxes without views or tools", () => {
    const html = renderSidebar({
      open: openMailboxFixture({
        folders: [
          folder("Inbox1", "Inbox", "inbox", 20, 5),
          folder("Draft1", "Drafts", "drafts", 3, 0),
          folder("Sent01", "Sent", "sent", 20, 2),
          folder("Arch01", "Archive", "archive", 9, 4),
          folder("Cust01", "Customers", "other", 9, 4),
        ],
      }),
      mailboxes: [
        { id: "Box001", name: "Support", health: "active", healthReason: null, receivingAddress: null },
        { id: "Box002", name: "Sales", health: "active", healthReason: null, receivingAddress: null },
        { id: "Box003", name: "Hidden box", health: "active", healthReason: null, receivingAddress: null },
      ],
      preferences: createMailboxPreferences({ pinnedMailboxIds: ["Box002"], hiddenMailboxIds: ["Box003"] }),
    });
    type Entry = { id: string; label: string; children?: Entry[] };
    const snapshot = JSON.parse(/<script[^>]*data-cloud-workspace-navigation[^>]*>(.*?)<\/script>/s.exec(html)![1]!) as { items: Entry[] };
    const flatten = (items: Entry[]): Entry[] => items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
    expect(flatten(snapshot.items).map((item) => item.label)).toEqual([
      "Mailboxes",
      "Sales",
      "Support",
      "Inbox",
      "Drafts",
      "Sent",
      "More",
      "Archive",
      "Customers",
      "Hidden",
      "Hidden box",
      "New mailbox",
      "Deleted mailboxes",
    ]);
  });

  test("Outbox and Send problems show only while they hold something or are open, in the sidebar and the phone navigation", async () => {
    const places = (html: string) => {
      type Entry = { id: string; children?: Entry[] };
      const snapshot = JSON.parse(/<script[^>]*data-cloud-workspace-navigation[^>]*>(.*?)<\/script>/s.exec(html)![1]!) as {
        items: Entry[];
      };
      const flatten = (items: Entry[]): Entry[] => items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
      return flatten(snapshot.items)
        .map((item) => item.id)
        .filter((id) => id === "scheduled" || id === "view:send_problems");
    };
    const links = async (html: string) =>
      (await selectHtml(html, 'a[href="/app/mail/Box001?scheduled=1"], a[href="/app/mail/Box001?view=send_problems"]')).length;
    const viewCounts = openMailboxFixture().viewCounts;
    const empty = renderSidebar({ open: openMailboxFixture() });
    expect(places(empty)).toEqual([]);
    expect(await links(empty)).toBe(0);
    for (const open of [
      openMailboxFixture({ scheduledCount: 2, viewCounts: { ...viewCounts, send_problems: 1 } }),
      openMailboxFixture({ scheduledMode: true }),
    ]) {
      const html = renderSidebar({ open });
      expect(places(html)).toEqual(open.scheduledMode ? ["scheduled"] : ["scheduled", "view:send_problems"]);
      expect(await links(html)).toBe(open.scheduledMode ? 1 : 2);
    }
    const problemsOpen = renderSidebar({ open: openMailboxFixture({ activeView: "send_problems" }) });
    expect(places(problemsOpen)).toEqual(["view:send_problems"]);
  });

  test("the notice that Focus is gone renders on the server above the mailboxes until the person closed it", async () => {
    const open = renderSidebar({ open: openMailboxFixture(), focusNoticeOpen: true });
    const [notice] = await selectHtml(open, '.mail-sidebar [role="status"].mail-focus-notice');
    expect(notice?.text).toContain("Focus is gone.");
    expect(notice?.text).toContain("Assigned to me");
    expect(notice?.text).toContain("Got it");
    // It comes first, so the mailboxes move once, when the person closes it.
    expect(open.indexOf("mail-focus-notice")).toBeLessThan(open.indexOf("data-mailbox"));
    for (const closed of [
      renderSidebar({ open: openMailboxFixture() }),
      renderSidebar({ open: openMailboxFixture(), focusNoticeOpen: false }),
    ])
      expect(await selectHtml(closed, ".mail-focus-notice")).toHaveLength(0);
  });

  test("mailbox navigation is enhanced only when its island owns mailbox switches", () => {
    for (const enhanced of [false, true]) {
      const html = renderSidebar({ open: openMailboxFixture(), onOpenMailbox: enhanced ? () => {} : undefined });
      const snapshot = JSON.parse(/<script[^>]*data-cloud-workspace-navigation[^>]*>(.*?)<\/script>/s.exec(html)![1]!);
      const entry = snapshot.items.find((item: { id: string }) => item.id === "mailboxes").children[0];
      expect(entry.navigation).toBe(enhanced ? "enhanced" : undefined);
      expect(entry.scroll).toBe(enhanced ? "preserve" : undefined);
    }
  });

  test("phone navigation distinguishes the mailbox context from its active folder", () => {
    const html = renderSidebar({
      mailboxes: [
        { id: "Box001", name: "Support", health: "active", healthReason: null, receivingAddress: null },
        { id: "Box002", name: "Sales", health: "active", healthReason: null, receivingAddress: null },
      ],
      open: openMailboxFixture({ activeFolderId: "Inbox1", folders: [folder("Inbox1", "Inbox", "inbox", 20, 5)] }),
    });
    type Entry = { id: string; context?: boolean; active?: boolean; children?: Entry[] };
    const snapshot: { items: Entry[] } = JSON.parse(/<script[^>]*data-cloud-workspace-navigation[^>]*>(.*?)<\/script>/s.exec(html)![1]!);
    const boxes = snapshot.items.find((item) => item.id === "mailboxes")!.children!;
    const current = boxes.find((item) => item.id === "mailbox:Box001")!;
    expect(current.context).toBe(true);
    expect(current.active).toBe(false);
    expect(current.children!.find((item) => item.id === "folder:Inbox1")!.active).toBe(true);
    expect(boxes.find((item) => item.id === "mailbox:Box002")!.context).toBe(false);
    expect(snapshot.items.find((item) => item.id === "focus")).toBeUndefined();
  });

  test("a hidden open mailbox stays expanded, and a folder marks its own row instead of the mailbox", async () => {
    const html = renderSidebar({
      preferences: createMailboxPreferences({ pinnedMailboxIds: [], hiddenMailboxIds: ["Box001"] }),
      open: openMailboxFixture({ activeFolderId: "Inbox1", folders: [folder("Inbox1", "Inbox", "inbox", 20, 5)] }),
    });
    expect((await selectHtml(html, ".mail-sidebar-hidden-mailboxes button[aria-expanded]"))[0]?.attributes["aria-expanded"]).toBe("true");
    expect((await selectHtml(html, '[data-mailbox="Box001"] a'))[0]?.attributes["aria-current"]).toBeUndefined();
    expect((await selectHtml(html, 'a[href="/app/mail/Box001?folder=Inbox1"]'))[0]?.attributes["aria-current"]).toBe("page");
    expect(html).toContain(", 5 unread");
  });
  test("marks where Only in the folder is set and keeps the unread count beside it", () => {
    const folder = (id: string, name: string, overrides: Partial<MailFolderView> = {}): MailFolderView => ({
      id,
      parentId: null,
      name,
      role: "other",
      providerRole: "other",
      configuredRole: null,
      selectable: true,
      display: "everywhere",
      effectiveDisplay: "everywhere",
      displayInheritedFromFolderId: null,
      displayNeutral: false,
      namespaceKinds: ["personal"],
      discoveryState: "active",
      missingSince: null,
      syncStatus: "current",
      total: 0,
      unread: 0,
      ...overrides,
    });
    const html = renderSidebar({
      open: openMailboxFixture({
        folders: [
          folder("Fold01", "Newsletter", { display: "folder_only", effectiveDisplay: "folder_only", unread: 12 }),
          folder("Fold02", "Shared", { display: "folder_only", effectiveDisplay: "folder_only" }),
          folder("Fold03", "Projects", {
            parentId: "Fold02",
            effectiveDisplay: "folder_only",
            displayInheritedFromFolderId: "Fold02",
            unread: 2,
          }),
          folder("Fold04", "Customers", { unread: 3 }),
        ],
      }),
    });
    const desktop = html.slice(html.indexOf('class="k2b-app-workspace__sidebar-desktop'));

    expect(desktop.match(/data-mail-folder-only/g)).toHaveLength(2);
    expect(desktop).toContain('title="Newsletter: only in the folder, not in combined views such as Needs action"');
    expect(desktop).toContain('title="Shared: only in the folder, not in combined views such as Needs action"');
    expect(desktop).toContain('title="Projects"');
    expect(desktop).toContain('title="Customers"');
    const newsletter = desktop.slice(desktop.indexOf('title="Newsletter'), desktop.indexOf('title="Shared'));
    expect(newsletter).toContain('<span class="sr-only">Only in the folder</span>');
    expect(newsletter).toContain("12");
    // Unread counts use the shared status, present from the first paint also at zero,
    // so a long folder name keeps one line and the first new mail never moves the rows below.
    expect(newsletter).toContain('data-unread="count"');
    expect(newsletter).toContain(", 12 unread");
    const shared = desktop.slice(desktop.indexOf('title="Shared'), desktop.indexOf('title="Projects'));
    expect(shared).toContain('class="k2b-app-workspace__sidebar-status"');
    expect(shared).not.toContain("data-unread");

    // The phone navigation names it too, below the folder's name.
    type Entry = { id: string; description?: string; children?: Entry[] };
    const json = /<script[^>]*data-cloud-workspace-navigation[^>]*>(.*?)<\/script>/s.exec(html)?.[1];
    const flatten = (entries: Entry[]): Entry[] => entries.flatMap((entry) => [entry, ...flatten(entry.children ?? [])]);
    const phone = flatten((JSON.parse(json ?? "{}") as { items: Entry[] }).items).filter((entry) => entry.id.startsWith("folder:"));
    expect(Object.fromEntries(phone.map((entry) => [entry.id, entry.description ?? null]))).toEqual({
      "folder:Fold01": "Only in the folder",
      "folder:Fold02": "Only in the folder",
      "folder:Fold03": null,
      "folder:Fold04": null,
    });
  });

  test("the open mailbox lists Code after Sent for those who may see it, also in the phone navigation", () => {
    const folders = [
      folder("Fold01", "Inbox", "inbox", 4, 1),
      folder("Fold02", "Sent", "sent", 9, 0),
      folder("Fold03", "Archive", "archive", 3, 0),
    ];
    const without = renderSidebar({ open: openMailboxFixture({ folders }) });
    expect(without).not.toContain('href="/app/mail/Box001/code"');
    const html = renderSidebar({ open: openMailboxFixture({ folders, code: { active: true, attention: true } }) });
    const group = html.slice(html.indexOf("mail-sidebar-folders"));
    // Inbox, Sent, then Code, then More: the folder rows keep their places.
    expect(group.indexOf('title="Sent"')).toBeLessThan(group.indexOf('href="/app/mail/Box001/code"'));
    expect(group.indexOf('href="/app/mail/Box001/code"')).toBeLessThan(group.indexOf(">More<"));
    // The shared status: a warning dot, and the phrase in the row's accessible name.
    expect(html).toContain('class="k2b-app-workspace__sidebar-status-attention"');
    expect(html).toContain(", Code needs attention<");
    // While Code is open, the mailbox row itself is not the current place.
    type Entry = { id: string; active?: boolean; href?: string; description?: string; children?: Entry[] };
    const json = /<script[^>]*data-cloud-workspace-navigation[^>]*>(.*?)<\/script>/s.exec(html)?.[1];
    const flatten = (entries: Entry[]): Entry[] => entries.flatMap((entry) => [entry, ...flatten(entry.children ?? [])]);
    const entries = flatten((JSON.parse(json ?? "{}") as { items: Entry[] }).items);
    expect(entries.find((entry) => entry.id === "code")).toMatchObject({
      href: "/app/mail/Box001/code",
      active: true,
      description: "Code needs attention",
    });
    expect(entries.find((entry) => entry.id === "mailbox:Box001")?.active).toBe(false);
  });
});
