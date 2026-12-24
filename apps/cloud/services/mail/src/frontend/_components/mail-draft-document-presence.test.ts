import { expect, test } from "bun:test";
import { otherDraftWriters } from "./mail-draft-document-presence";

test("the other writers count distinct people, even with multiple sessions or identical names", () => {
  const author = { userId: "Usr002", name: "Tom Berg", color: "#2f6fb2", position: 2 };
  const viewers = [{ ...author, userId: "Usr001" }, author, { ...author, position: 5 }, { ...author, userId: "Usr003", color: "#235167" }];
  expect(otherDraftWriters(viewers, "Usr001")).toEqual([
    { name: "Tom Berg", color: "#2f6fb2" },
    { name: "Tom Berg", color: "#235167" },
  ]);
  expect(otherDraftWriters([author], "Usr002")).toEqual([]);
});
