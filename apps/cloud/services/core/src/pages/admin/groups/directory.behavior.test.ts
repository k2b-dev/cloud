import { expect, spyOn, test } from "bun:test";
import { createRoot } from "solid-js";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../packages/ui/test/dom";
import { groups as entries, membersPage, page, workshop } from "./groups.fixture";
import { groupsMessages } from "./messages";
import { groupsHref } from "./query";

const fixture = async (failed = false) => {
  const dom = createDomTestHarness();
  const id = workshop.record.id;
  const href = (q: string, member: string, details = false) => groupsHref(q, id, { member, details });
  const here = href("", "");
  dom.window.history.replaceState(null, "", here);
  const calls: string[] = [];
  let read = async (url: string) => Response.json(url.includes("/members") ? membersPage([]) : page(entries));
  const requests = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: unknown) => {
        const url = input instanceof Request ? input.url : String(input);
        calls.push(url);
        return read(url);
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  const { createGroupDirectory } = await import("./directory");
  const { groups, members, dispose } = createRoot((dispose) => ({
    ...createGroupDirectory(
      "",
      failed ? null : page(entries),
      { id, ...workshop, failed: false, details: false, search: "" },
      () => groupsMessages.resolve(["de"]).t,
    ),
    dispose,
  }));
  const address = () => dom.window.location.pathname + dom.window.location.search;
  const pending = () => dom.document.documentElement.hasAttribute("data-nav-pending");
  return {
    groups,
    members,
    calls,
    dom,
    address,
    href,
    pending,
    respond: (handler: typeof read) => {
      read = handler;
    },
    async cleanup() {
      dispose();
      requests.mockRestore();
      await dom.cleanup();
    },
  };
};

test.skipIf(isServer)("a group keeps both searches and its open tab in one entry, including on traversal", async () => {
  const { groups, members, dom, href, address, pending, calls, respond, cleanup } = await fixture();
  try {
    const visits = dom.window.history.length;
    expect(calls).toEqual([]);
    members.show(true);
    expect(address()).toBe(href("", "", true));
    expect(calls).toEqual([]);
    const answer = Promise.withResolvers<Response>();
    respond(async () => answer.promise);
    members.searchFor("ada");
    await Bun.sleep(0);
    expect(pending()).toBe(true);
    expect(address()).toBe(href("", "", true));
    answer.resolve(Response.json(membersPage([])));
    await Bun.sleep(0);
    expect(address()).toBe(href("", "ada", true));
    respond(async (url) => Response.json(url.includes("/members") ? workshop.members : page(entries)));
    groups.searchFor("haus");
    await Bun.sleep(0);
    expect(address()).toBe(href("haus", "ada", true));
    expect(dom.window.history.length).toBe(visits);
    expect(calls).toHaveLength(2);
    dom.window.history.replaceState(null, "", href("", ""));
    dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
    await Bun.sleep(0);
    expect(members.details()).toBe(false);
    expect(members.search()).toBe("");
    expect(groups.search()).toBe("");
    expect(members.entries()).toHaveLength(workshop.members.items.length);
    expect(calls).toHaveLength(4);
    expect(address()).toBe(href("", ""));
    expect(pending()).toBe(false);
  } finally {
    await cleanup();
  }
});

test.skipIf(isServer)("a failed member search retries in its pane without changing the address or reloading the directory", async () => {
  const { groups, members, href, address, calls, pending, respond, cleanup } = await fixture();
  try {
    respond(async (url) => (url.includes("?q=niemand") ? new Response(null, { status: 503 }) : Response.json(workshop.members)));
    members.searchFor("niemand");
    await Bun.sleep(0);
    expect(members.failed()).toBe(true);
    expect(groups.failed()).toBe(false);
    expect(address()).toBe(href("", ""));
    expect(pending()).toBe(false);
    expect(calls).toHaveLength(1);
    respond(async () => Response.json(membersPage([])));
    members.retry();
    await Bun.sleep(0);
    expect(members.failed()).toBe(false);
    expect(address()).toBe(href("", "niemand"));
    expect(members.entries()).toEqual([]);
    expect(calls.every((url) => url.includes("/members"))).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls.filter((url) => url.includes("?q=niemand"))).toHaveLength(2);
  } finally {
    await cleanup();
  }
});

test.skipIf(isServer)("a directory the server could not read waits for input and loads when returning to the empty search", async () => {
  const { groups, href, address, calls, pending, cleanup } = await fixture(true);
  try {
    await Bun.sleep(0);
    expect(groups.failed()).toBe(true);
    expect(calls).toEqual([]);
    groups.searchFor("team");
    await Bun.sleep(0);
    expect(address()).toBe(href("team", ""));
    groups.searchFor("");
    await Bun.sleep(0);
    expect(address()).toBe(href("", ""));
    expect(calls).toHaveLength(2);
    expect(groups.failed()).toBe(false);
    expect(pending()).toBe(false);
  } finally {
    await cleanup();
  }
});
