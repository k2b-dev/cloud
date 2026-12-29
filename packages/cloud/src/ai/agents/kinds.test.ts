import { expect, test } from "bun:test";
import { AGENT_KINDS, type AgentKind, agentKindOf } from "./kinds";

test("the two stored facts of an agent lead to its kind and back", () => {
  for (const kind of Object.keys(AGENT_KINDS) as AgentKind[]) {
    const { owned, privateChats } = AGENT_KINDS[kind];
    expect(agentKindOf({ ownerUserId: owned ? "person" : null, privateChats })).toBe(kind);
  }
  expect(() => agentKindOf({ ownerUserId: "person", privateChats: true })).toThrow();
});

test("each kind has exactly what #7306 gives it", () => {
  const having = (fact: Exclude<keyof (typeof AGENT_KINDS)["team"], "accountAccess">) =>
    (Object.keys(AGENT_KINDS) as AgentKind[]).filter((kind) => AGENT_KINDS[kind][fact]);
  expect(having("owned")).toEqual(["personal"]);
  expect(having("privateChats")).toEqual(["private_chats"]);
  for (const fact of ["threads", "triggers", "code"] as const) expect(having(fact)).toEqual(["personal", "team"]);
  expect(having("shareable")).toEqual(["team", "private_chats"]);
  expect(having("canBeDefault")).toEqual(["personal"]);
  expect(having("learnsAboutPerson")).toEqual(["personal", "private_chats"]);
  expect(Object.values(AGENT_KINDS).map((kind) => kind.accountAccess)).toEqual(["owner", "own", "own"]);
});
