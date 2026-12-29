import { expect, test } from "bun:test";
import { defineCliCommands } from "../commands";
import type { CloudCliContext } from "../index";
import { metricsCommands } from "./metrics";

const module = defineCliCommands({ name: "admin", summary: "Metrics", commands: metricsCommands });
const key = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Working",
  status: "active",
  state: "active",
  tokenPrefix: "ab12",
  expiresAt: null,
  lastUsedAt: null,
};
const items = [key, { ...key, name: "Stopped", state: "account_disabled" }];

const table = async (args: string[], locale: string) => {
  const rows: Record<string, unknown>[] = [];
  const ctx: CloudCliContext = {
    args,
    flags: {},
    options: { profile: "test", server: "https://cloud.example.test", token: "test", output: "text", locale },
    getDefault: async () => undefined,
    setDefault: async () => undefined,
    createApiClient: () => {
      throw new Error("unused");
    },
    fetch: async () => Response.json({ items, page: 1, perPage: 20, total: 2, hasNext: false }),
    readJson: (response) => response.json(),
    print: () => {},
    write: async () => {},
    error: () => {},
    json: () => {},
    jsonLine: () => {},
    table: (shown) => void rows.push(...shown),
  };
  await module.run(ctx);
  return rows;
};

test("the list of scrape tokens says that the account of a token is disabled", async () => {
  for (const [locale, words] of [
    ["en", ["Active", "Account disabled"]],
    ["de", ["Aktiv", "Konto deaktiviert"]],
  ] as const) {
    expect((await table(["metrics", "tokens", "list"], locale)).map((row) => row.state)).toEqual([...words]);
  }
});
