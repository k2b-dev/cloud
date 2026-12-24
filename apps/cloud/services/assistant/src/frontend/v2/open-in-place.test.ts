import { expect, test } from "bun:test";
import { openInPlace } from "./open-in-place";

/** What a click on a link hands over: the moves it makes are recorded. */
const click = (open: () => Promise<boolean>) => {
  const moves: string[] = [];
  const done = Promise.resolve(
    openInPlace(open)({ push: () => void moves.push("push"), fallback: () => void moves.push("fallback") } as never),
  );
  return { moves, done };
};

test("a link that opened its target writes the address", async () => {
  const link = click(async () => true);
  await link.done;
  expect(link.moves).toEqual(["push"]);
});

// The chat is still loading when the person goes elsewhere; its late completion must not bring the old place back.
test("an open that a newer navigation superseded moves nothing, however late it completes", async () => {
  let complete!: (opened: boolean) => void;
  const link = click(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  expect(link.moves).toEqual([]);
  complete(false);
  await link.done;
  expect(link.moves).toEqual([]);
});

test("only an open that failed loads the address as a page", async () => {
  const link = click(async () => {
    throw new Error("offline");
  });
  await link.done;
  expect(link.moves).toEqual(["fallback"]);
});
