import { expect, test } from "bun:test";
import { PAST_PAGE_BYTES, sendPastPage } from "./send-past-page";

/** A request that waits for `answer`, and what it was sent with. */
const request = () => {
  const answer = Promise.withResolvers<string>();
  const seen: RequestInit[] = [];
  const send = (init: RequestInit) => {
    seen.push(init);
    return answer.promise;
  };
  return { answer, seen, send };
};
const longest = { description: "漢".repeat(5000), expectedDescription: "字".repeat(5000) };

test("saves on their way share what a browser finishes for a page that is gone", async () => {
  const [first, second, third] = [request(), request(), request()];
  const done = sendPastPage(longest, first.send);
  // Two of the longest descriptions do not fit, so the second goes out as an ordinary request instead of being refused.
  const ordinary = sendPastPage(longest, second.send);
  const small = sendPastPage({ title: "Count stock" }, third.send);
  expect([first.seen, second.seen, third.seen]).toEqual([[{ keepalive: true }], [{}], [{ keepalive: true }]]);
  first.answer.resolve("saved");
  expect(await done).toBe("saved");
  const after = request();
  void sendPastPage(longest, after.send);
  expect(after.seen).toEqual([{ keepalive: true }]);
  for (const { answer } of [second, third, after]) answer.resolve("saved");
  await Promise.all([ordinary, small]);
});

test("a refused save gives its share back, and one that never fits goes out as an ordinary request", async () => {
  const failed = request();
  const saving = sendPastPage(longest, failed.send);
  failed.answer.reject(new Error("No connection"));
  expect(saving).rejects.toThrow("No connection");
  await saving.catch(() => undefined);
  const next = request();
  void sendPastPage(longest, next.send);
  const large = request();
  void sendPastPage({ description: "a".repeat(PAST_PAGE_BYTES) }, large.send);
  expect([next.seen, large.seen]).toEqual([[{ keepalive: true }], [{}]]);
  next.answer.resolve("saved");
  large.answer.resolve("saved");
});
