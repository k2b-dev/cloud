import { expect, test } from "bun:test";
import { readThreadsPlace, samePlace, threadsHref, threadsPlace } from "./thread-place";

const LIST = "/app/assistant/agents/example";
const read = (href: string) => readThreadsPlace(new URL(href, "http://cloud.test").searchParams);

test("the address holds the filter and the search, of the list and of each thread", () => {
  expect(threadsHref(LIST, threadsPlace("all", "  "))).toBe(LIST);
  expect(threadsHref(LIST, threadsPlace("all", ""), "a/b")).toBe(`${LIST}/a%2Fb`);
  for (const place of [
    threadsPlace("all", ""),
    threadsPlace("open", ""),
    threadsPlace("all", "100 % & more"),
    threadsPlace("archived", "ä?#_"),
  ]) {
    expect(read(threadsHref(LIST, place))).toEqual(place);
    expect(read(threadsHref(LIST, place, "thread"))).toEqual(place);
  }
});

test("an address that nobody made shows every thread, and a long search is cut as the server takes it", () => {
  expect(read(`${LIST}?filter=strange`)).toEqual({ filter: "all", search: "" });
  expect(read(`${LIST}?filter=&search=%20`)).toEqual({ filter: "all", search: "" });
  expect(read(`${LIST}?search=${"x".repeat(300)}`).search).toHaveLength(200);
});

test("two places are the same when both parts are", () => {
  expect(samePlace(threadsPlace("open", "a "), threadsPlace("open", "a"))).toBe(true);
  expect(samePlace(threadsPlace("open", "a"), threadsPlace("all", "a"))).toBe(false);
  expect(samePlace(threadsPlace("open", "a"), threadsPlace("open", "b"))).toBe(false);
});
