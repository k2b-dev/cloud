import { describe, expect, test } from "bun:test";
import type { SpaceItemAssignee, SpaceItemClaim } from "@/contracts";
import { spaceScreenProps } from "../workspace/space-screen.fixture";
import { itemFaces, itemPeople } from "./ItemRow";

const base = spaceScreenProps("/app/spaces/Space1?view=list").state.itemsResult.items[0]!;
const other = "44444444-4444-4444-8444-444444444444";
const person = (index: number): SpaceItemAssignee => ({
  kind: "user",
  id: `66666666-6666-4666-8666-${String(index).padStart(12, "0")}`,
  displayName: `Person ${index}`,
  avatarHash: null,
});
const crowd = Array.from({ length: 12 }, (_, index) => person(index + 1));
const userClaim: SpaceItemClaim = {
  id: "55555555-5555-4555-8555-555555555555",
  actor: { kind: "user", id: other },
  displayName: "Mira Beck",
  avatarHash: "abc",
  claimedAt: "2026-09-26T08:00:00.000Z",
};
const botClaim: SpaceItemClaim = {
  ...userClaim,
  actor: { kind: "service_account", id: other },
  displayName: "Task worker",
  avatarHash: null,
};
const item = (assignees: SpaceItemAssignee[], claim: SpaceItemClaim | null) => ({ ...base, assignees, claim });
const names = (faces: ReturnType<typeof itemFaces>) => faces.map((face) => face.name);

// The board's card and the list's row draw these faces as their avatar stack (the v1 stack's cases, #5996).
describe("the people of a Space item", () => {
  test("the holder leads, once: unassigned before every assignee, assigned moved to the front", () => {
    expect(names(itemFaces(item(crowd, null)))).toEqual(crowd.map((entry) => entry.displayName));
    expect(names(itemFaces(item(crowd, userClaim)))).toEqual(["Mira Beck", ...crowd.map((entry) => entry.displayName)]);

    const assignedHolder = { ...person(12), displayName: "Mira Beck" };
    const faces = itemFaces(
      item([...crowd.slice(0, 11), assignedHolder], { ...userClaim, actor: { kind: "user", id: assignedHolder.id } }),
    );
    expect(faces).toHaveLength(12);
    expect(faces[0]).toEqual({ name: "Mira Beck", userId: assignedHolder.id, avatarHash: "abc" });
    expect(names(faces).filter((name) => name === "Mira Beck")).toHaveLength(1);
  });

  test("a service account and an assignee with the same ID stay two people", () => {
    const faces = itemFaces(item([{ kind: "user", id: other, displayName: "Mira Beck", avatarHash: null }], botClaim));
    expect(faces).toEqual([
      { name: "Task worker", userId: null, avatarHash: null },
      { name: "Mira Beck", userId: other, avatarHash: null },
    ]);
  });

  test("an assigned service account that holds the task stands once, first", () => {
    const bot: SpaceItemAssignee = { kind: "service_account", id: other, displayName: "Task worker", avatarHash: null };
    expect(names(itemFaces(item([person(1), bot], botClaim)))).toEqual(["Task worker", "Person 1"]);
    expect(names(itemFaces(item([], botClaim)))).toEqual(["Task worker"]);
  });

  test("names people in the stack's order, the holder as on it", () => {
    const onIt = ({ name }: { name: string }) => `${name} is on it`;
    expect(itemPeople(item([person(1), person(2), { ...person(3), id: other, displayName: "Mira Beck" }], userClaim), onIt)).toEqual([
      "Mira Beck is on it",
      "Person 1",
      "Person 2",
    ]);
    expect(itemPeople(item([person(1)], botClaim))).toEqual(["Task worker", "Person 1"]);
    expect(itemPeople(item([person(1)], null), onIt)).toEqual(["Person 1"]);
  });
});
