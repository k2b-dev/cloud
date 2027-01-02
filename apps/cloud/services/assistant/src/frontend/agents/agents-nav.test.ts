import { expect, test } from "bun:test";
import { agentList, listedAgent } from "./agents.fixture";
import { agentsMessages } from "./agents-messages";
import { type AgentsPlace, agentPageMenu, agentsNavGroups, openAgentId, spokenAgent } from "./agents-nav";

// The sidebar as data: which rows stand where, what each one shows, and what a screen reader hears.

const t = agentsMessages.resolve(["en"]).t;
const href = (place: AgentsPlace) => `/${place.kind}${"agentId" in place ? `/${place.agentId}` : ""}`;
const list = agentList({
  waiting: 4,
  agents: [
    listedAgent({ id: "gustav", name: "Gustav", isDefault: true, picture: null, waiting: 1 }),
    listedAgent({ id: "recipes", name: "Recipes" }),
    listedAgent({ id: "invoices", name: "Invoices", kind: "team", waiting: 2, working: true }),
    listedAgent({ id: "support", name: "Support", kind: "private_chats" }),
  ],
});
const groupsOf = (open: AgentsPlace | null, shown: typeof list | undefined, loading = false) =>
  agentsNavGroups({ list: shown, loading, open, t, face: () => undefined, href });
const groups = (open: AgentsPlace | null) => groupsOf(open, list);
const labels = (open: AgentsPlace | null) => groups(open).map(({ items }) => items?.map(({ label }) => label));
const row = (open: AgentsPlace | null, label: string) =>
  groups(open)
    .flatMap(({ items }) => items ?? [])
    .find((item) => item.label === label);

test("the own agents come first, then what waits and the Skills, then the shared agents", () => {
  expect(groups(null).map(({ label }) => label)).toEqual([undefined, "Shared"]);
  expect(labels(null)).toEqual([
    ["Gustav", "Recipes", "Waits for you", "Skills"],
    ["Invoices", "Support"],
  ]);
});

test("only the open agent shows the way to its threads, and one with private chats has none", () => {
  expect(labels({ kind: "agent", agentId: "recipes" })[0]).toEqual(["Gustav", "Recipes", "Threads", "Waits for you", "Skills"]);
  expect(labels({ kind: "threads", agentId: "invoices" })[1]).toEqual(["Invoices", "Threads", "Support"]);
  expect(labels({ kind: "agent", agentId: "support" })[1]).toEqual(["Invoices", "Support"]);
  // An agent that is not in the list opens nothing.
  expect(labels({ kind: "agent", agentId: "unknown" })).toEqual(labels(null));
});

test("exactly one row is the open one", () => {
  const open = (place: AgentsPlace | null) =>
    groups(place)
      .flatMap(({ items }) => items ?? [])
      .filter(({ current }) => current)
      .map(({ label }) => label);
  expect(open({ kind: "agent", agentId: "gustav" })).toEqual(["Gustav"]);
  expect(open({ kind: "threads", agentId: "gustav" })).toEqual(["Threads"]);
  expect(open({ kind: "waiting" })).toEqual(["Waits for you"]);
  expect(open({ kind: "skills" })).toEqual(["Skills"]);
  expect(open(null)).toEqual([]);
});

test("each row leads where the page says", () => {
  expect(row(null, "Invoices")?.href).toBe("/agent/invoices");
  expect(row({ kind: "agent", agentId: "invoices" }, "Threads")?.href).toBe("/threads/invoices");
  expect(row(null, "Waits for you")?.href).toBe("/waiting");
  expect(row(null, "Skills")?.href).toBe("/skills");
});

test("a number stands only where something waits", () => {
  expect(row(null, "Gustav")?.count).toBe(1);
  expect(row(null, "Recipes")?.count).toBeUndefined();
  expect(row(null, "Waits for you")?.count).toBe(4);
  expect(groupsOf(null, agentList({ agents: [], waiting: 0 }))[0]?.items?.[0]).toMatchObject({ label: "Waits for you", count: undefined });
});

test("a screen reader hears the name, the kind, what waits and that an agent works", () => {
  const [gustav, recipes, invoices, support] = list.agents;
  expect(spokenAgent(gustav!, t)).toBe("Gustav, your agent, 1 thing waits for you");
  expect(spokenAgent(recipes!, t)).toBe("Recipes, your agent");
  expect(spokenAgent(invoices!, t)).toBe("Invoices, shared agent, 2 things wait for you, works right now");
  expect(spokenAgent(support!, t)).toBe("Support, shared agent with private chats");
  expect(spokenAgent(invoices!, agentsMessages.resolve(["de"]).t)).toBe(
    "Invoices, geteilter Agent, 2 Sachen warten auf dich, arbeitet gerade",
  );
});

test("only an agent with private chats has the lock, and its text is a whole sentence", () => {
  expect(
    groups(null).flatMap(({ items }) => items?.flatMap(({ label, sign }) => (sign ? [[label, sign.icon, sign.label]] : [])) ?? []),
  ).toEqual([["Support", "lock", "Every person has a chat of their own with this agent, which only they can see."]]);
});

test("the group of the shared agents says what it knows: loading, none, or nothing after a failure", () => {
  const shared = (shown: typeof list | undefined, loading = false) => {
    const group = groupsOf(null, shown, loading)[1];
    return [group?.loading, group?.empty];
  };
  const none = agentList({ agents: [], waiting: 0 });
  expect(shared(undefined, true)).toEqual(["Agents are loading", undefined]);
  expect(shared(undefined)).toEqual([undefined, undefined]);
  expect(shared(none)).toEqual([undefined, "None yet"]);
  // A list that is read again stays as it is.
  expect(shared(none, true)).toEqual([undefined, "None yet"]);
  expect(groupsOf(null, undefined, true).map(({ items }) => items?.map(({ label }) => label))).toEqual([["Waits for you", "Skills"], []]);
});

test("the head on the phone has the pages that the sidebar shows below the row", () => {
  const entries = (agent: (typeof list.agents)[number], open: AgentsPlace) =>
    agentPageMenu(agent, open, t, { href }).map((entry) =>
      typeof entry === "object" && "label" in entry ? [entry.label, entry.page] : null,
    );
  expect(entries(list.agents[0]!, { kind: "threads", agentId: "gustav" })).toEqual([
    ["Chat", false],
    ["Threads", true],
  ]);
  expect(entries(list.agents[3]!, { kind: "agent", agentId: "support" })).toEqual([["Chat", true]]);
});

test("only the chat and the threads belong to an agent", () => {
  expect(openAgentId({ kind: "threads", agentId: "gustav" })).toBe("gustav");
  expect(openAgentId({ kind: "waiting" })).toBeNull();
  expect(openAgentId(null)).toBeNull();
});

test("both languages have the same texts", () => {
  expect(agentsMessages.check()).toEqual([]);
});
