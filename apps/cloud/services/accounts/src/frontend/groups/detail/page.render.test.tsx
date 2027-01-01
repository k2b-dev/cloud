import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BaseGroup, CloudRuntime, GroupRelations, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { accountsAppService, audit, coreSettings, linuxIdentities } from "@k2b/cloud/services";
import { Hono } from "hono";
import type { EntityListItem } from "@/contracts";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../../tests/fixtures/rail-snapshot";

const root = mkdtempSync(join(tmpdir(), "accounts-group-detail-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: handler } = await import("./page");

const admin = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "admin",
  roles: ["user", "admin"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Admin",
  displayName: "Ada Admin",
  mail: "admin@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;
const person = {
  ...admin,
  id: "11111111-1111-4111-8111-000000000002",
  uid: "pia",
  roles: ["user"],
  displayName: "Pia Person",
} satisfies User;

const groupId = "22222222-2222-4222-8222-222222222222";
const finance: BaseGroup = { id: groupId, name: "finance", provider: "local", description: null, gidnumber: null, personalOwner: null };
const empty = { items: [], page: 1, perPage: 100, total: 0, hasNext: false };
const ada: EntityListItem = {
  kind: "user",
  user: { ...admin, id: "11111111-1111-4111-8111-0000000000ad", uid: "ada", displayName: "Ada Renz" },
};
const memberGroup = (index: number): EntityListItem => ({
  kind: "group",
  group: {
    id: `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`,
    name: `team-${index}`,
    provider: "local",
    description: null,
    gidnumber: null,
    personalOwner: null,
  },
  relation: { direct: true },
});

const all = "00000000-0000-4000-8000-000000000001";
const relationsAround: GroupRelations = {
  focus: groupId,
  depth: 2,
  managers: false,
  groupCount: 2,
  nodes: [
    { id: all, name: "All staff", provider: "local", members: 3, contains: 1, inCycle: false },
    { id: groupId, name: "finance", provider: "local", members: 4, contains: 0, inCycle: false },
  ],
  columns: [{ key: "u1", items: [{ id: all, via: groupId }], backs: [], hidden: 0 }],
  roots: null,
  selected: {
    id: groupId,
    parents: { ids: [all], total: 1 },
    children: { ids: [], total: 0 },
    manages: null,
    managedBy: null,
    cycle: null,
    managerCycle: null,
  },
  cycles: { count: 0, first: null },
  truncated: false,
  cyclesComplete: true,
  managerCyclesComplete: true,
};

/** The HTML of a page body: how many elements it has and how many loading marks (none on the first picture). */
const weigh = (html: string) => {
  const body = html.slice(html.indexOf("<body"));
  return { elements: (body.match(/<[a-zA-Z][^>]*>/g) ?? []).length, loaders: (body.match(/k2-skel|aria-busy="true"/g) ?? []).length };
};

/** Serves the detail page; the entities answer `entities` for the page asked for, with `total` entries in all. */
const withGroup = async (
  options: {
    viewer?: User;
    group?: BaseGroup;
    total: number;
    entities?: (page: number, perPage: number) => EntityListItem[];
    relations?: () => ReturnType<typeof accountsAppService.group.relations>;
    /** The group's audit events, newest first. */
    audit?: Awaited<ReturnType<typeof audit.latest>> | null;
  },
  run: (
    app: Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>,
    calls: {
      pages: number[];
      entity: unknown[];
      relations: unknown[];
      audit: number;
      auditAsked: Parameters<typeof audit.latest>[0][];
      names: unknown[];
      faces: number;
      counts: number;
      wholeLists: number;
    },
  ) => Promise<void>,
) => {
  const calls = {
    pages: [] as number[],
    entity: [] as unknown[],
    relations: [] as unknown[],
    faces: 0,
    counts: 0,
    wholeLists: 0,
    audit: 0,
    auditAsked: [] as Parameters<typeof audit.latest>[0][],
    names: [] as unknown[],
  };
  const viewer = options.viewer ?? admin;
  const spies = [
    stubRailSnapshot(),
    spyOn(coreSettings, "get").mockResolvedValue(false),
    spyOn(linuxIdentities, "configuration").mockResolvedValue({
      enabled: false,
      rangeStart: 10000,
      rangeEnd: 20000,
      homeTemplate: "/home/{uid}",
      loginShell: "/bin/bash",
    }),
    spyOn(accountsAppService.group, "get").mockResolvedValue(options.group ?? finance),
    spyOn(accountsAppService.accountRequest, "countPending").mockResolvedValue(0),
    spyOn(accountsAppService.group.parent, "list").mockResolvedValue(empty),
    spyOn(accountsAppService.group.managedGroup, "list").mockResolvedValue(empty),
    // the record pages and counts in the database: it never loads a whole member or manager list
    spyOn(accountsAppService.group.member, "list").mockImplementation(async () => {
      calls.wholeLists += 1;
      return empty;
    }),
    // like the service: the exact target, the asked actions and outcome, newest first, at most the limit
    spyOn(audit, "latest").mockImplementation(async (config) => {
      calls.audit += 1;
      calls.auditAsked.push(config);
      if (options.audit === null) throw new Error("audit unavailable");
      return (options.audit ?? [])
        .filter(
          (entry) =>
            entry.target.type === config.target?.type &&
            entry.target.id === config.target?.id &&
            (!config.actions || config.actions.includes(entry.action)) &&
            (!config.outcome || entry.outcome === config.outcome),
        )
        .slice(0, config.limit);
    }),
    spyOn(accountsAppService.group.manager, "list").mockImplementation(async () => {
      calls.wholeLists += 1;
      return empty;
    }),
    // Like the service: a page past the end is empty, but the total still counts every entry.
    spyOn(accountsAppService.group, "relations").mockImplementation(async (input) => {
      calls.relations.push(input);
      return options.relations ? options.relations() : { ok: true, data: relationsAround };
    }),
    spyOn(accountsAppService.entity, "list").mockImplementation(async (input) => {
      // the managers' first faces with their number, the key figures' counts and the activity's names are reads of their own
      if (input.managerOfGroupId && input.pagination?.perPage === 4) {
        calls.faces += 1;
        return { items: [ada, memberGroup(7)], page: 1, perPage: 4, total: 3, hasNext: false };
      }
      if ((input.memberOfGroupId || input.parentGroupId) && input.pagination?.perPage === 1) {
        calls.counts += 1;
        const total = input.parentGroupId ? 1 : input.kinds?.includes("group") ? 2 : input.kinds?.includes("service_account") ? 1 : 11;
        return { items: [], page: 1, perPage: 1, total, hasNext: total > 1 };
      }
      if (input.userIds || input.groupIds || input.serviceAccountIds) {
        calls.names.push(input);
        return { items: [ada, memberGroup(7)], page: 1, perPage: 10, total: 2, hasNext: false };
      }
      calls.entity.push(input);
      const page = input.pagination?.page ?? 1;
      const perPage = input.pagination?.perPage ?? 100;
      calls.pages.push(page);
      const items =
        options.entities?.(page, perPage) ??
        Array.from({ length: Math.max(0, Math.min(perPage, options.total - (page - 1) * perPage)) }, (_, offset) =>
          memberGroup((page - 1) * perPage + offset + 1),
        );
      return { items, page, perPage, total: options.total, hasNext: page * perPage < options.total };
    }),
  ];
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user: viewer });
    c.set("accessSubject", { type: "user", userId: viewer.id });
    c.set("credentialKind", "session");
    c.set("user", viewer);
    c.set("runtime", { apps: [] });
    await next();
  });
  app.get("/app/accounts/groups/:id", ...handler);
  try {
    await run(app, calls);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};

const open = (app: Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>, query: string, language = "en") =>
  app.request(`/app/accounts/groups/${groupId}${query}`, { headers: { "Accept-Language": language } });

test("the tabs are links that keep the list context and clear the tab's own search, page and display", async () => {
  await withGroup({ total: 1000 }, async (app) => {
    for (const current of ["members", "managers", "member-of"]) {
      const response = await open(app, `?tab=${current}&search=ada&page=3&indirect=true&service_accounts=true&list_search=ops&list_page=2`);
      const html = await response.text();
      expect(response.status, html).toBe(200);
      const nav = html.match(/<nav[^>]*data-k2-part="Tabs"[^>]*>[\s\S]*?<\/nav>/)?.[0];
      expect(nav).toContain('aria-label="Group detail sections"');
      const links = [...nav!.matchAll(/<a\b([^>]*)>/g)];
      expect(links).toHaveLength(4);
      for (const [index, tab] of ["members", "managers", "member-of", "relations"].entries()) {
        const attrs = links[index]![1]!;
        expect(attrs).toContain(`href="/app/accounts/groups/${groupId}?list_search=ops&amp;list_page=2&amp;tab=${tab}"`);
        expect(attrs.includes('aria-current="page"')).toBe(tab === current);
      }
    }
  });
});

test("the members tab reads the search, the indirect members and the service accounts from the address", async () => {
  await withGroup({ total: 3 }, async (app, calls) => {
    await open(app, "?search=ada&indirect=true&service_accounts=true");
    expect(calls.entity[0]).toMatchObject({
      search: "ada",
      memberOfGroupId: groupId,
      recursive: true,
      kinds: ["user", "group", "service_account"],
    });
    await open(app, "?tab=managers&indirect=true");
    expect(calls.entity[1]).toMatchObject({ managerOfGroupId: groupId, kinds: ["user", "group"] });
    expect(calls.entity[1]).not.toHaveProperty("recursive");
    // nobody to name: no read besides the tab's own
    expect(calls.names).toEqual([]);
    expect(calls.faces).toBe(2);
  });
});

test("a members page past the end opens the last page with the same filters instead of an empty group", async () => {
  await withGroup({ total: 150 }, async (app) => {
    const response = await open(app, "?list_page=2&list_scope=all&tab=members&indirect=true&page=7");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      `/app/accounts/groups/${groupId}?list_page=2&list_scope=all&tab=members&indirect=true&page=2`,
    );
  });
  await withGroup({ total: 3 }, async (app) => {
    // With one page left, the URL names no page at all.
    const response = await open(app, "?list_scope=all&page=2");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`/app/accounts/groups/${groupId}?list_scope=all`);
  });
});

test("the last page itself and an empty group answer without a redirect, with no loading mark", async () => {
  await withGroup({ total: 150 }, async (app) => {
    const response = await open(app, "?page=2");
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain(">team-101<");
    expect(html).toContain(">team-150<");
    expect(html).toContain("Page 2 of 2");
    expect(html).not.toContain("This group has no members.");
    expect(weigh(html).loaders).toBe(0);
  });
  await withGroup({ total: 0 }, async (app) => {
    const html = await (await open(app, "")).text();
    expect(html).toContain("This group has no members.");
    expect(weigh(html).loaders).toBe(0);
  });
});

test("opening a group from page 2 of the list shows its first members and leads back to that list", async () => {
  await withGroup({ total: 3 }, async (app, calls) => {
    // The list's paging and scope stay list context: they lead back to the list but do not page the members.
    const response = await open(app, "?list_search=fin&list_page=2&list_scope=managed");
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(calls.pages).toEqual([1]);
    for (const name of ["team-1", "team-2", "team-3"]) expect(html).toContain(`>${name}<`);
    expect(html).toContain('href="/app/accounts/groups?q=fin&amp;page=2&amp;scope=managed"');
  });
});

for (const [language, shown] of [
  ["de", "Presse-Team"],
  ["en", "presse-team"],
] as const)
  test(`${language}: a parent group shows its display name and links by ID`, async () => {
    const parent: EntityListItem = {
      kind: "group",
      group: {
        id: "33333333-3333-4333-8333-0000000000aa",
        provider: "local",
        name: "presse-team",
        description: null,
        gidnumber: null,
        personalOwner: null,
      },
      relation: { direct: true },
    };
    await withGroup({ total: 1, entities: () => [parent] }, async (app) => {
      const html = await (await open(app, "?tab=member-of", language)).text();
      // the row opens the group by its ID and shows its display name
      expect(html).toContain(`href="/app/accounts/groups/33333333-3333-4333-8333-0000000000aa">${shown}</a>`);
    });
  });

test("a personal Linux group names its user, explains why it stays, and links administrators to the user", async () => {
  const personal: BaseGroup = {
    ...finance,
    name: "qdt",
    gidnumber: 10001,
    personalOwner: { id: person.id, uid: "qdt", displayName: "Quinn Doe" },
  };
  for (const language of ["en", "de"] as const) {
    await withGroup({ group: personal, total: 0 }, async (app) => {
      const html = await (await open(app, "", language)).text();
      // the head says the group is personal; the facts say whose it is
      expect(html).toContain(language === "en" ? ">Personal · " : ">Persönlich · ");
      expect(html).toMatch(language === "en" ? />Belongs to</ : />Gehört zu</);
      expect(html).toContain(
        language === "en"
          ? "This is Quinn Doe's personal Linux group. It can't be deleted while it is their primary group."
          : "Das ist die persönliche Linux-Gruppe von Quinn Doe. Sie kann nicht gelöscht werden, solange sie deren primäre Gruppe ist.",
      );
      expect(html).toContain(`href="/app/accounts/users/${person.id}"`);
    });
  }
  // Someone who cannot open user details reads the owner's name only, and no explanation of a deed they cannot take.
  await withGroup({ viewer: person, group: personal, total: 0 }, async (app) => {
    const html = await (await open(app, "")).text();
    expect(html).toContain(">Personal · ");
    expect(html).toContain(">Quinn Doe<");
    expect(html).not.toContain(`href="/app/accounts/users/${person.id}"`);
    expect(html).not.toContain("be deleted while");
  });
});

test("the first picture is lighter than the v1 page and has no loading mark", async () => {
  await withGroup({ total: 5 }, async (app) => {
    const html = await (await open(app, "")).text();
    const { elements, loaders } = weigh(html);
    // The v1 page rendered 565 elements for five members (measured 25.11.2026); v2 must not grow past it.
    expect(elements).toBeLessThan(565);
    expect(loaders).toBe(0);
  });
});

test("the relations view draws the levels around the group and keeps its state and the list context in every link", async () => {
  await withGroup({ total: 0 }, async (app, calls) => {
    const response = await open(app, "?tab=relations&depth=3&managers=1&list_search=ops&sel=" + all + "&expand=u1,x2");
    const html = await response.text();
    expect(response.status, html).toBe(200);
    expect(calls.relations[0]).toMatchObject({ focus: groupId, selected: all, depth: 3, managers: true, view: "graph", expand: ["u1"] });
    // the relations tab reads no members
    expect(calls.entity).toEqual([]);
    expect(html).toContain("Contained in · level 1");
    expect(html).toContain(
      `href="/app/accounts/groups/${groupId}?list_search=ops&amp;tab=relations&amp;sel=${all}&amp;depth=3&amp;managers=1&amp;expand=u1"`,
    );
    expect(weigh(html).loaders).toBe(0);
  });
});

test("a group without relations to show and a failed read each say so in place; others see no relations tab", async () => {
  await withGroup(
    { total: 0, relations: async () => ({ ok: false, error: { code: "NOT_FOUND", message: "Group not found", status: 404 } }) },
    async (app) => {
      const html = await (await open(app, "?tab=relations")).text();
      expect(html).toContain("This group has no relations.");
    },
  );
  await withGroup(
    {
      total: 0,
      relations: async () => {
        throw new Error("database unavailable");
      },
    },
    async (app) => {
      const html = await (await open(app, "?tab=relations")).text();
      expect(html).toContain("Could not load relations");
      expect(html).toContain('data-k2-part="Failed"');
    },
  );
  await withGroup({ viewer: person, total: 0 }, async (app, calls) => {
    const html = await (await open(app, "?tab=relations")).text();
    expect(calls.relations).toEqual([]);
    expect(html.match(/<nav[^>]*data-k2-part="Tabs"[^>]*>[\s\S]*?<\/nav>/)?.[0]).not.toContain("tab=relations");
    expect(html).toContain("This group has no members.");
  });
});

const event = (id: number, action: string, target: string, metadata: Record<string, unknown> = {}) => ({
  id,
  createdAt: "2026-11-25T09:42:00.000Z",
  action,
  outcome: "allowed" as const,
  actor: { userId: ada.kind === "user" ? ada.user.id : null, uid: "ada", provider: "local", roles: ["admin"] },
  target: { type: "group", id: target, label: "finance", provider: "local" },
  reason: null,
  errorCode: null,
  errorMessage: null,
  requestId: null,
  metadata,
});

test("the first row counts the direct members by kind, the managers with their faces and the sub-groups, from counts", async () => {
  for (const tab of ["", "?tab=managers", "?tab=member-of"]) {
    await withGroup({ total: 3, entities: () => [memberGroup(7)] }, async (app, calls) => {
      const html = await (await open(app, tab)).text();
      expect(html).toContain('class="gr-facts"');
      // one count each of people, service accounts and sub-groups (and of the parents where the tab does not list them)
      expect(html).toContain("11 people · 1 service account");
      expect(html).toContain(">Sub-groups<");
      expect(calls.counts).toBe(tab === "?tab=member-of" ? 3 : 4);
      // the managers' first faces and their number come in one read of four
      expect(html).toMatch(/data-k2-part="Avatar.Stack"[^>]*aria-label="Ada Renz, team-7"/);
      expect(calls.faces).toBe(1);
      expect(calls.names).toEqual([]);
      expect(calls.wholeLists).toBe(0);
    });
  }
});

test("administrators read the group's last changes as sentences; others never read the audit log", async () => {
  const adaId = ada.kind === "user" ? ada.user.id : "";
  const audited = [
    event(4, "accounts.group.member.add", groupId, { userId: "11111111-1111-4111-8111-00000000beef" }),
    event(3, "accounts.group.member.add", groupId, { userId: adaId }),
    event(2, "accounts.group.member.add", "33333333-3333-4333-8333-000000000099", { userId: adaId }),
    event(1, "accounts.group.update", groupId),
  ];
  await withGroup({ total: 3, audit: audited }, async (app, calls) => {
    const html = await (await open(app, "")).text();
    expect(html).toContain(">Activity<");
    expect(html).toContain("changed the description");
    expect(html.match(/data-k2-part="Digest.Entry"/g)).toHaveLength(3);
    expect(html).toContain('datetime="2026-11-25T09:42:00.000Z"');
    const entries: { action: string; who: string }[] = [];
    new HTMLRewriter()
      .on('[data-k2-part="Digest.Entry"][data-timeline]', {
        element: () => {
          entries.push({ action: "", who: "" });
        },
      })
      .on('[data-k2-part="Digest.Entry"][data-timeline] .k2-row-l1', {
        text: (part) => {
          entries.at(-1)!.action += part.text;
        },
      })
      .on('[data-k2-part="Digest.Entry"][data-timeline] .k2-row-l2', {
        text: (part) => {
          entries.at(-1)!.who += part.text;
        },
      })
      .transform(html);
    expect(entries).toHaveLength(3);
    expect(entries.find((entry) => entry.action === "added Ada Renz")?.who).toStartWith("Ada Renz · ");
    // the event of another group with a similar name stays out
    expect(html.match(/changed the description|added /g)?.length).toBe(3);
    expect(calls.audit).toBe(1);
    // the log is asked exactly: this group, the changes the side column tells, at most five
    expect(calls.auditAsked[0]).toMatchObject({ target: { type: "group", id: groupId }, outcome: "allowed", limit: 5 });
    expect(calls.auditAsked[0]?.actions).toContain("accounts.group.member.add");
    expect(calls.auditAsked[0]?.actions).not.toContain("accounts.group.relations");
    // Ada is one of the managers whose faces the page reads; only the one nobody on the page names costs a read
    expect(calls.names).toHaveLength(1);
    expect(calls.names[0]).toMatchObject({ userIds: ["11111111-1111-4111-8111-00000000beef"], kinds: ["user"] });
  });
  // newer events the column does not tell never push older changes out: five show while five exist
  const crowded = [
    ...[20, 19, 18].map((id) => event(id, "accounts.group.relations", groupId)),
    ...[10, 9, 8, 7, 6, 5].map((id) => event(id, "accounts.group.update", groupId)),
  ];
  await withGroup({ total: 3, audit: crowded }, async (app) => {
    const html = await (await open(app, "")).text();
    expect(html.match(/changed the description/g)?.length).toBe(5);
  });
  await withGroup({ total: 3, audit: null }, async (app, calls) => {
    const html = await (await open(app, "")).text();
    expect(calls.audit).toBe(1);
    expect(calls.names).toHaveLength(0);
    expect(html).toContain("The log could not be read.");
    expect(html).toContain(">Retry<");
    expect(html).not.toContain('data-k2-part="Digest.Entry"');
  });
  await withGroup({ viewer: person, total: 3, audit: audited }, async (app, calls) => {
    const html = await (await open(app, "")).text();
    expect(calls.audit).toBe(0);
    expect(html).not.toContain(">Activity<");
  });
});
