import { afterEach, expect, spyOn, test } from "bun:test";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "../../server/request-timeout";
import { listStoragePackages } from "./list";

const config = {
  endpoint: "https://s3.example.test",
  bucket: "archive",
  region: "test",
  access_key_id: "test-key",
  secret_access_key: "test-secret",
};
let transport: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | undefined;
afterEach(() => transport?.mockRestore());

test("listing signs two bounded pages and reads encoded package prefixes", async () => {
  transport = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const url = new URL(String(input));
        expect(url.searchParams.get("max-keys")).toBe("1000");
        expect(new Headers(init?.headers).get("authorization")).toStartWith("AWS4-HMAC-SHA256 ");
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        const prefix = url.searchParams.get("prefix")!;
        return new Response(
          `<ListBucketResult><IsTruncated>${prefix === "private/"}</IsTruncated><CommonPrefixes><Prefix>${encodeURIComponent(`${prefix}shop/`)}</Prefix></CommonPrefixes></ListBucketResult>`,
        );
      },
      { preconnect: fetch.preconnect },
    ),
  );
  expect(await listStoragePackages(config)).toEqual({ packages: ["shop"], truncated: true });
  expect(transport).toHaveBeenCalledTimes(2);
});

const stalledTransport = (signals: AbortSignal[]) => {
  transport = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const signal = init?.signal;
        if (!signal) throw new Error("Missing cancellation");
        signals.push(signal);
        return new Promise<Response>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
      { preconnect: fetch.preconnect },
    ),
  );
};

test("request abort cancels both listings and an already aborted request starts neither", async () => {
  const signals: AbortSignal[] = [];
  stalledTransport(signals);
  const caller = new AbortController();
  const listing = listStoragePackages(config, caller.signal);
  caller.abort(new Error("request closed"));
  await expect(listing).rejects.toThrow("request closed");
  expect(signals).toHaveLength(2);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  await expect(listStoragePackages(config, caller.signal)).rejects.toThrow("request closed");
  expect(transport).toHaveBeenCalledTimes(2);
});

test(
  "the server request budget cancels a listing that never answers",
  async () => {
    const signals: AbortSignal[] = [];
    stalledTransport(signals);
    await expect(listStoragePackages(config)).rejects.toThrow("Storage listing deadline exceeded");
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  },
  REQUEST_IDLE_TIMEOUT_SECONDS * 1000 + 5000,
);
