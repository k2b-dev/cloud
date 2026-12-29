import { describe, expect, test } from "bun:test";
import { FileProviderError } from "./file-provider-error";
import type { FileProviderSource } from "./file-providers";
import { createProviderList } from "./provider-list";

const source = (appId: string): FileProviderSource => ({
  appId,
  name: appId,
  icon: "ti ti-folders",
  list: "folder.list",
  context: false,
  tree: false,
  recent: false,
  parts: [],
  read: "file.read",
  maxBytes: 1_000,
});

describe("one page's provider list", () => {
  test("a refresh reads the catalog behind the kept list, once at a time, and replaces it", async () => {
    const answers = [[source("drive")], [source("drive"), source("vault")]];
    let loads = 0;
    const list = createProviderList(async () => answers[loads++]!);
    await list.providers();
    expect(list.known()?.map((entry) => entry.appId)).toEqual(["drive"]);
    const first = list.refresh();
    expect(list.refresh()).toBe(first);
    expect(list.known()?.map((entry) => entry.appId)).toEqual(["drive"]);
    expect((await first).map((entry) => entry.appId)).toEqual(["drive", "vault"]);
    expect(list.known()?.map((entry) => entry.appId)).toEqual(["drive", "vault"]);
    expect((await list.providers()).length).toBe(2);
    expect(loads).toBe(2);
  });

  test("a failed refresh keeps the list; a refused one empties it and asks again next time", async () => {
    const answers: (() => Promise<FileProviderSource[]>)[] = [
      async () => [source("drive")],
      async () => {
        throw new TypeError("Failed to fetch");
      },
      async () => {
        throw new FileProviderError("UNAUTHORIZED", "Sign in", 401);
      },
    ];
    let loads = 0;
    const list = createProviderList(() => answers[loads++]!());
    await list.providers();
    expect((await list.refresh()).map((entry) => entry.appId)).toEqual(["drive"]);
    expect(list.known()?.length).toBe(1);
    expect(list.requested()).toBe(true);
    expect(await list.refresh()).toEqual([]);
    expect(list.known()).toEqual([]);
    expect(list.requested()).toBe(false);
  });

  test("a dialog's signal reaches the load it starts, so closing it stops the catalog read", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const list = createProviderList(async (signal) => {
      signals.push(signal);
      return [source("drive")];
    });
    const dialog = new AbortController();
    await list.providers(dialog.signal);
    await list.refresh(dialog.signal);
    expect(signals).toEqual([dialog.signal, dialog.signal]);
  });

  test("without a kept list, a refresh is the first load", async () => {
    let loads = 0;
    const list = createProviderList(async () => {
      loads++;
      return [source("drive")];
    });
    expect((await list.refresh()).length).toBe(1);
    expect(loads).toBe(1);
  });
});

test("a load stopped by its dialog is not the answer of the next one", async () => {
  const signals: (AbortSignal | undefined)[] = [];
  const list = createProviderList((signal) => {
    signals.push(signal);
    return new Promise((resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      if (signals.length === 2) resolve([]);
    });
  });
  const closed = new AbortController();
  const first = list.providers(closed.signal);
  closed.abort();
  const second = list.providers(new AbortController().signal);
  await expect(first).rejects.toThrow();
  expect(await second).toEqual([]);
  expect(signals).toHaveLength(2);
  expect(list.requested()).toBe(true);
});

describe("the page belongs to someone else", () => {
  test("neither the kept list nor an answer that is still under way comes back", async () => {
    const answers = Array.from({ length: 4 }, () => Promise.withResolvers<FileProviderSource[]>());
    let loads = 0;
    const list = createProviderList(() => answers[loads++]!.promise);
    // The very first load is still out.
    const first = list.providers();
    list.forget();
    const second = list.providers();
    expect(loads).toBe(2);
    answers[0]!.resolve([source("of-the-first")]);
    await first;
    expect(list.known()).toBeUndefined();
    answers[1]!.resolve([source("drive")]);
    await second;
    // A refresh is out, behind the kept list.
    const refresh = list.refresh();
    list.forget();
    expect(list.known()).toBeUndefined();
    const last = list.refresh();
    expect(loads).toBe(4);
    answers[2]!.resolve([source("of-the-first")]);
    await refresh;
    expect(list.known()).toBeUndefined();
    answers[3]!.reject(new TypeError("Failed to fetch"));
    await expect(last).rejects.toThrow();
    expect(list.known()).toBeUndefined();
    expect(list.requested()).toBe(false);
  });
});
