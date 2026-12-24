import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { type ComponentProps, createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { chatMessages } from "../messages";
import type { ChatWorkspaceProps } from "./ChatWorkspace.island";

const root = mkdtempSync(resolve(tmpdir(), "chat-workspace-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { LocaleProvider } = await import("@k2b/ui");
const { default: ChatWorkspace } = await import("./ChatWorkspace.island");
const { default: DiscoverChannels } = await import("./DiscoverChannels");
const { default: ForYou } = await import("./ForYou");
const now = "2026-10-12T10:30:00.000Z";
const viewerId = "11111111-1111-4111-8111-111111111111";
const conversation: NonNullable<ChatWorkspaceProps["open"]>["conversation"] = {
  notifications: null,
  mentionsUnread: 0,
  threads: 0,
  channel: false,
  member: true,
  id: "Chat01",
  name: "Delivery board",
  title: "Delivery board",
  icon: null,
  purpose: null,
  memberCount: 3,
  unread: 0,
  read: { lastReadSeq: null, unreadFromSeq: null, joinedSeq: 0 },
  archived: false,
  pinnedRank: null,
  withGuests: false,
  peerDeactivated: false,
  permission: "write",
  rev: 1,
  createdAt: now,
  lastActivityAt: now,
  lastMessage: null,
};
const props = (): ChatWorkspaceProps => ({
  cursor: "c.0",
  sidebar: { items: [], nextCursor: null },
  open: null,
  chatId: null,
  view: "all",
  threadsPage: false,
  guest: false,
  panel: null,
  viewerId,
  dateConfig: { timeZone: "UTC", firstDayOfWeek: 1 },
  now,
});
const render = (locale: string, data: ChatWorkspaceProps) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(ChatWorkspace, data);
      },
    }),
  );

describe("ChatWorkspace server render", () => {
  for (const locale of ["en", "de-DE"]) {
    const t = chatMessages.resolve([locale]).t;
    test(`empty sidebar and work area in ${locale}`, () => {
      const html = render(locale, props());
      // the sidebar says it in one quiet line in the middle, the work area with a motif
      expect(html).toMatch(
        new RegExp(`data-align="center"[^>]*data-variant="inline"[^>]*><div class="k2b-placeholder__description">${t.noneYet}`),
      );
      expect(html).toContain('data-name="welcome"');
      expect(html).toMatch(new RegExp(`<h2 [^>]*k2b-placeholder__title[^>]*>${t.noChatsTitle}</h2>`));
      expect(html).toContain(t.noChats);
    });
    test(`channel discovery renders its authorized seed after loading in ${locale}`, () => {
      const channel = { ...conversation, channel: true, purpose: "Decisions for the studio" };
      const html = renderChild(locale, () =>
        createComponent(DiscoverChannels, {
          initial: { items: [channel], nextCursor: null },
          query: "studio",
          revision: 0,
          onQuery: () => {},
          onSubscribe: async () => {},
          onOpen: async () => {},
          onBack: async () => {},
        }),
      );
      expect(html).toContain(t.browseChannels);
      expect(html).toContain(t.discoverSubtitle);
      expect(html).toContain(channel.purpose);
      expect(html).toContain(t.subscribed);
      expect(html).toContain('value="studio"');
      expect(html).not.toContain(t.noChats);
    });
    test(`list titles, sender previews, times and selection placeholder in ${locale}`, () => {
      const rows: ChatWorkspaceProps["sidebar"]["items"] = [
        {
          ...conversation,
          id: "Chat01",
          title: "Own last message",
          lastMessage: {
            thread: null,
            id: "Chat010001",
            author: { type: "user", id: viewerId, name: "Robin" },
            preview: "Sent the invoice",
            createdAt: now,
          },
        },
        {
          ...conversation,
          id: "Chat02",
          title: "Two people",
          memberCount: 2,
          archived: false,
          pinnedRank: null,
          withGuests: false,
          peerDeactivated: false,
          lastMessage: {
            thread: null,
            id: "Chat020001",
            author: { type: "user", id: "22222222-2222-4222-8222-222222222222", name: "Nora Weber" },
            preview: "Arriving soon",
            createdAt: now,
          },
        },
        {
          ...conversation,
          id: "Chat03",
          title: "Group chat",
          lastMessage: {
            thread: null,
            id: "Chat030001",
            author: { type: "user", id: "22222222-2222-4222-8222-222222222222", name: "Nora Weber" },
            preview: "Bring photos",
            createdAt: now,
          },
        },
        { ...conversation, id: "Chat04", title: "Empty chat", lastActivityAt: "2026-10-11T10:30:00.000Z" },
      ];
      const html = render(locale, { ...props(), sidebar: { items: rows, nextCursor: null } });
      for (const row of rows) expect(html).toContain(row.title);
      for (const line of [
        t.ownPreview({ text: "Sent the invoice" }),
        "Arriving soon",
        t.senderPreview({ name: "Nora", text: "Bring photos" }),
        t.noMessagesYet,
      ])
        expect(html).toContain(line);
      expect(html).toContain('datetime="2026-10-12T10:30:00.000Z"');
      expect(html).toContain("10:30");
      expect(html).toContain(t.yesterday);
      expect(html).toMatch(new RegExp(`<h2 [^>]*k2b-placeholder__title[^>]*>${t.selectChatTitle}</h2>`));
      expect(html).toContain(t.selectChat);
    });
    for (const permission of ["write", "read"] as const) {
      test(`open ${permission} chat header and composer in ${locale}`, () => {
        const data = props();
        data.chatId = conversation.id;
        data.open = {
          conversation: { ...conversation, permission },
          page: { items: [], seqHead: 0, rev: 1, from: 1, to: 0 },
          threads: { general: { unread: 0, lastMessage: null }, items: [] },
          focus: null,
        };
        const html = render(locale, data);
        expect(html).toContain(conversation.title);
        expect(html).toContain(t.members({ count: 3 }));
        // a view without a single message, such as an item's thread nobody has answered in
        expect(html).toMatch(
          new RegExp(
            `k2b-virtual-feed__empty[\\s\\S]*data-name="welcome"[\\s\\S]*${t.noMessagesTitle}</h2>[\\s\\S]*${permission === "write" ? t.writeFirstMessage : t.messagesAppearHere}`,
          ),
        );
        // Readers get a quiet line in the composer's place instead of a field they cannot use.
        if (permission === "read") {
          expect(html).not.toContain("<textarea");
          expect(html).toContain(t.readOnlyIn({ title: conversation.title }));
        } else {
          expect(html).toContain(`placeholder="${t.composerPlaceholder({ title: conversation.title })}"`);
          expect(html).not.toContain(t.readOnlyIn({ title: conversation.title }));
        }
      });
    }
    test(`no access reveals neither chat title nor address identifier in ${locale}`, () => {
      const html = render(locale, { ...props(), chatId: "Secret", open: null });
      expect(html).toContain('data-name="lock"');
      expect(html).toMatch(new RegExp(`<h2 [^>]*k2b-placeholder__title[^>]*>${t.noAccessTitle}</h2>`));
      expect(html).toContain(t.noAccessDescription);
      expect(html).not.toContain("Secret board");
      expect(html).not.toContain("Secret");
    });
  }
});

test("SSR retains personal archive and Unread navigation and saved collapsed state", () => {
  const html = render("en", {
    ...props(),
    archived: true,
    filter: "unread",
    collapsed: ["pinned", "chats"],
    chatId: conversation.id,
    open: {
      conversation: { ...conversation, archived: true },
      threads: { general: { unread: 0, lastMessage: null }, items: [] },
      page: { items: [], rev: 1, seqHead: 0, from: 1, to: 0 },
      focus: null,
    },
    sidebar: { items: [{ ...conversation, archived: true }], nextCursor: null },
  });
  expect(html).toContain(`/app/chat/archive?filter=unread`);
  // The filter beside the search shows the chosen view.
  expect(html).toMatch(/<button data-active="true"[^>]*aria-label="Filter chats: Unread"[^>]*chat-list-filter/);
  const collapsed = render("en", {
    ...props(),
    collapsed: ["pinned"],
    sidebar: { items: [{ ...conversation, pinnedRank: 0 }], nextCursor: null },
  });
  expect(collapsed.replaceAll(/<!--.*?-->/g, "")).toMatch(
    /<button[^>]*class="k2b-app-workspace__sidebar-section-toggle"[^>]*aria-expanded="false"[^>]*>Pinned/,
  );
});

test("the panel renders the same authorized chat with internal links and no way out of the panel", () => {
  const html = render("en", {
    ...props(),
    embedded: true,
    sidebar: { items: [conversation], nextCursor: null },
    chatId: conversation.id,
    open: {
      conversation,
      page: { items: [], seqHead: 0, rev: 1, from: 1, to: 0 },
      threads: { general: { unread: 0, lastMessage: null }, items: [] },
      focus: null,
    },
  });
  expect(html).toContain('href="/app/chat/panel/c/Chat01"');
  expect(html).toContain('href="/app/chat/panel"');
  expect(html).not.toContain('href="/app/chat/c/');
  expect(html).toContain("All chats");
  expect(html).toMatch(/<textarea[^>]*disabled/);
  expect(html).toContain(conversation.title);
});

test("panel personal navigation retains archive and unread context", () => {
  const html = render("en", {
    ...props(),
    embedded: true,
    archived: true,
    filter: "unread",
    chatId: conversation.id,
    open: {
      conversation: { ...conversation, archived: true, unread: 2 },
      threads: { general: { unread: 0, lastMessage: null }, items: [] },
      page: { items: [], rev: 1, seqHead: 0, from: 1, to: 0 },
      focus: null,
    },
    sidebar: { items: [{ ...conversation, archived: true, unread: 2 }], nextCursor: null },
  });
  expect(html).toContain('href="/app/chat/panel/archive?filter=unread"');
  expect(html).toContain('href="/app/chat/panel/c/Chat01?filter=unread&amp;list=archive"');
  expect(html).not.toContain('href="/app/chat/c/');
});

test("the panel keeps a chat's threads below the panel route", () => {
  const html = render("en", {
    ...props(),
    embedded: true,
    sidebar: { items: [{ ...conversation, threads: 1 }], nextCursor: null },
    chatId: conversation.id,
    view: "general",
    open: {
      conversation: { ...conversation, threads: 1 },
      page: { items: [], seqHead: 0, rev: 1, from: 1, to: 0 },
      threads: { general: { unread: 0, lastMessage: null }, items: [] },
      focus: null,
    },
  });
  // In the panel the head's way back is "All chats"; the thread picker beside the title leads to the overview.
  expect(html).toMatch(
    /<a[^>]*href="\/app\/chat\/panel"[^>]*aria-label="All chats"|<a[^>]*aria-label="All chats"[^>]*href="\/app\/chat\/panel"/,
  );
  expect(html).not.toContain('href="/app/chat/c/Chat01/threads"');
});

for (const locale of ["en", "de"])
  for (const type of ["spaces.space", "notebooks.notebook"]) {
    test(`system membership has no invented count in the list, header, overview and info: ${locale}, ${type}`, () => {
      const system = { ...conversation, kind: "system" as const, resource: { type, id: "Space1" }, memberCount: 0 };
      const data: ChatWorkspaceProps = {
        ...props(),
        chatId: system.id,
        panel: "info",
        sidebar: { items: [system], nextCursor: null },
        open: {
          conversation: system,
          page: { items: [], seqHead: 0, rev: 1, from: 1, to: 0 },
          threads: { general: { unread: 0, lastMessage: null }, items: [] },
          focus: null,
        },
      };
      for (const threadsPage of [false, true]) {
        const html = render(locale, { ...data, threadsPage });
        expect(html.match(/.{0,100}0 (?:members|Mitglieder).{0,100}/g)).toBeNull();
        expect(html).toContain(locale === "de" ? "Mitglieder: alle mit Zugriff" : "Members: everyone with access");
      }
    });
  }

const { default: ThreadMetadata } = await import("./ThreadMetadata");
const { default: ChatList } = await import("./ChatList");
const { default: ChatSystemChats } = await import("./ChatSystemChats");
const renderChild = (locale: string, child: () => ReturnType<typeof createComponent>) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return child();
      },
    }),
  );

for (const locale of ["en", "de"]) {
  for (const summaryCursor of ["", "Page02", null]) {
    test(`partial sidebar summaries stay visibly unknown in ${locale}, cursor ${JSON.stringify(summaryCursor)}`, () => {
      const row = {
        ...conversation,
        kind: "system" as const,
        summaryCursor,
        ...(summaryCursor === null ? { incomplete: true as const } : {}),
        unread: 0,
      };
      const html = render(locale, { ...props(), sidebar: { items: [row], nextCursor: null } });
      expect(html).toContain(locale === "de" ? "Ungelesene Nachrichten noch nicht vollständig gezählt" : "Unread count is incomplete");
      expect(html).not.toContain("chat-system-chats--read");
      expect(html).toContain("…");
    });
  }
  test(`partial positive counts are lower bounds, including in an active chat in ${locale}`, () => {
    const row = { ...conversation, kind: "system" as const, summaryCursor: "Page02", unread: 3 };
    const list = {
      href: (id: string) => `/app/chat/c/${id}`,
      onPersonal: () => {},
      pending: false,
      activeId: row.id,
      viewerId,
      dateConfig: props().dateConfig,
      now: () => new Date(now),
      onOpen: () => {},
      onMarkRead: () => {},
      onMarkUnread: () => {},
    };
    const html = renderChild(locale, () =>
      createComponent(ChatList, {
        ...list,
        rows: [row],
        system: true,
        hasMore: false,
        onMore: () => {},
      }),
    );
    expect(html).toContain("3+");
    const section = renderChild(locale, () =>
      createComponent(ChatSystemChats, {
        list,
        current: null,
        updates: [row],
        unavailableId: null,
        expanded: false,
        onExpanded: () => {},
        onOpen: () => {},
        state: { page: () => undefined, status: () => "ready", more: () => false, load: async () => {} },
      }),
    );
    expect(section).toContain("3+");
    expect(section).not.toContain("chat-system-chats--read");
  });
  test(`completed zero summaries keep the read section in ${locale}`, () => {
    const row = { ...conversation, kind: "system" as const, summaryCursor: null, unread: 0 };
    const html = render(locale, { ...props(), sidebar: { items: [row], nextCursor: null } });
    expect(html).toContain("chat-system-chats--read");
  });
}

test("thread metadata renders the provider's localized context without interpreting dates", () => {
  const html = renderChild("de", () =>
    createComponent(ThreadMetadata, {
      dateConfig: { timeZone: "Europe/Berlin", firstDayOfWeek: 1 },
      resource: {
        ref: { type: "inventory.item", id: "uuid" },
        title: "Item",
        permission: "read",
        typeTitle: "Inventory item",
        icon: "ti ti-package",
        context: "Lieferung am 30. Oktober",
        href: "/app/inventory/item",
      },
    }),
  );
  expect(html).toContain("Lieferung am 30. Oktober");
});

test("system chat links keep personal Unread separate from the thread directory filter", () => {
  const system = { ...conversation, kind: "system" as const, member: false, unread: 2, resource: { type: "spaces.space", id: "Space1" } };
  const html = render("en", {
    ...props(),
    embedded: true,
    filter: "unread",
    chatId: system.id,
    open: {
      conversation: system,
      threads: { general: { unread: 2, lastMessage: null }, items: [] },
      page: { items: [], rev: 1, seqHead: 0, from: 1, to: 0 },
      focus: null,
    },
  });
  expect(html).toContain("/app/chat/panel/c/Chat01?panel=info&amp;listFilter=unread");
  expect(html).not.toContain("/app/chat/panel/c/Chat01?panel=info&amp;filter=unread");
});

test("a skipped discussion provider leaves a visible notice with retry, not a silent gap", () => {
  const list = {
    href: (id: string) => `/app/chat/c/${id}`,
    onPersonal: () => {},
    pending: false,
    activeId: null,
    viewerId,
    dateConfig: props().dateConfig,
    now: () => new Date(now),
    onOpen: () => {},
    onMarkRead: () => {},
    onMarkUnread: () => {},
  };
  const html = renderChild("de", () =>
    createComponent(ChatSystemChats, {
      list,
      current: null,
      updates: [],
      unavailableId: null,
      expanded: true,
      onExpanded: () => {},
      onOpen: () => {},
      state: {
        page: () => ({ items: [], cursors: {}, skipped: ["inventory.shelf"] }),
        status: () => "ready",
        more: () => false,
        load: async () => {},
      },
    }),
  );
  expect(html).toContain("Einige Orte konnten gerade nicht geladen werden.");
  expect(html).toContain("Erneut versuchen");
});

for (const href of [undefined, "/app/inventory/item"])
  test(`system item SSR ${href ? "offers" : "hides"} every open-resource control`, () => {
    const system = {
      ...conversation,
      kind: "system" as const,
      resource: { type: "inventory.collection", id: "Warehouse" },
      threads: 1,
      incomplete: true as const,
    };
    const html = render("en", {
      ...props(),
      chatId: system.id,
      view: "Item01",
      open: {
        conversation: system,
        threads: {
          general: { unread: 0, lastMessage: null },
          items: [
            {
              id: "Item01",
              name: "Box",
              description: null,
              archived: false,
              unread: 0,
              read: null,
              lastMessage: null,
              createdAt: now,
              lastActivityAt: now,
              resource: {
                ref: { type: "inventory.item", id: "Box" },
                title: "Box",
                permission: "read",
                typeTitle: "Inventory item",
                icon: "ti ti-box",
                ...(href ? { href } : {}),
              },
            },
          ],
        },
        page: { items: [], rev: 1, seqHead: 0, from: 1, to: 0 },
        focus: null,
      },
    });
    if (href) expect(html.match(/href="\/app\/inventory\/item"/g)).toHaveLength(3);
    else {
      expect(html).not.toContain("chat-resource-head__link");
      expect(html).not.toContain("chat-resource-head__icon");
    }
    expect(html).toContain("Some discussions could not be checked.");
  });

test("a partial For you page offers Retry and does not claim the list is empty", () => {
  const html = renderChild("en", () =>
    createComponent(ForYou, {
      initial: { items: [], nextCursor: "", incomplete: true },
      basePath: "/app/chat",
      dateConfig: props().dateConfig,
      now: () => new Date(now),
      revision: 0,
      onOpen: async () => {},
      onBack: async () => {},
    }),
  );
  expect(html).toContain("Some discussions could not be checked.");
  expect(html).toContain(chatMessages.resolve(["en"]).t.retry);
  expect(html).not.toContain(chatMessages.resolve(["en"]).t.forYouEmptyTitle);
});

test("an empty and a failed For you page show a motif, one sentence and at most one underlined action", () => {
  for (const locale of ["en", "de"]) {
    const t = chatMessages.resolve([locale]).t;
    const page = (initial: ComponentProps<typeof ForYou>["initial"]) =>
      renderChild(locale, () =>
        createComponent(ForYou, {
          initial,
          basePath: "/app/chat",
          dateConfig: props().dateConfig,
          now: () => new Date(now),
          revision: 0,
          onOpen: async () => {},
          onBack: async () => {},
        }),
      );
    const empty = page({ items: [], nextCursor: "" });
    expect(empty).toMatch(/data-state="empty"[\s\S]*data-name="inbox"/);
    expect(empty).toMatch(new RegExp(`<h2 [^>]*k2b-placeholder__title[^>]*>${t.forYouEmptyTitle}</h2>`));
    expect(empty).toContain(t.forYouEmpty);
    expect(empty).not.toContain("k2-state-inline");
    const failed = page(null);
    expect(failed).toMatch(/data-state="error"[\s\S]*role="alert"[\s\S]*data-name="error"/);
    expect(failed).toMatch(new RegExp(`<h2 [^>]*k2b-placeholder__title[^>]*>${t.forYouFailedTitle}</h2>`));
    expect(failed.match(/k2-state-inline/g)).toHaveLength(1);
    expect(failed).toContain(t.retryInline);
  }
});

test("rare destinations use the same localized loading surface for SSR and their first client render", () => {
  for (const locale of ["en", "de"]) {
    const html = render(locale, {
      ...props(),
      channelsPage: true,
      channelQuery: "studio",
      channelPage: { items: [conversation], nextCursor: null },
    });
    expect(html).toContain(chatMessages.resolve([locale]).t.loadingCode);
    expect(html).toContain('class="chat-deferred-feedback"');
    expect(html).not.toContain(chatMessages.resolve([locale]).t.discoverSubtitle);
  }
});
