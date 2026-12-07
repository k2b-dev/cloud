import { expect, test } from "bun:test";
import { analyzeCode } from "./checker-analysis";
import { generateCodeSdk } from "./generator";
import { sdkFixture } from "./sdk.test-fixture";

const sdk = generateCodeSdk([sdkFixture()], {
  mode: "resource",
  owner: { kind: "resource", ref: { type: "work-shop.workshop", id: "one" } },
});
const routes = (source: string) => {
  const result = analyzeCode({ sdk, entry: "code.ts", aiOperations: [], files: { "code.ts": source } });
  expect(result.diagnostics).toEqual([]);
  return result.entrypoints.map((entry) => [entry.route?.path, entry.route?.accessHint]);
};

test("member audience hints combine visitor identity and the ordinary reader check without granting access", () => {
  expect(
    routes(`import { app, owner } from "@sdk";
app.get("/sign-in", c => c.text("Hello"));
app.get("/readers", async c => c.json(await owner.stock.list({})));
const groups: string[] = [];
app.use(async (c, next) => c.user?.groupIds.some(id => groups.includes(id)) ? next() : c.text("Denied", 403));
app.get("/identity", c => c.text("Hello"));
app.get("/both", async c => c.json(await owner.stock.list({})));
app.get("/shared", { audience: "owner-data" }, async c => c.json(await owner.stock.list({})));
app.get("/public", { public: true }, c => c.text("Public"));
export default app;`),
  ).toEqual([
    ["/sign-in", undefined],
    ["/readers", "readers"],
    ["/identity", "code"],
    ["/both", "code-readers"],
    ["/shared", "code"],
    ["/public", undefined],
  ]);
});

test("unplaced query helpers keep the reader condition; unmatched or unused user reads do not imply an audience", () => {
  expect(
    routes(`import { app, owner } from "@sdk";
async function load() { return owner.stock.list({}); }
app.use("/desk", async (c, next) => c.user?.id ? next() : c.text("Denied", 403));
app.get("/mine", async c => { const unused = () => c.user; return c.json(await load()); });
app.get("/desk", async c => c.json(await load()));
export default app;`),
  ).toEqual([
    ["/mine", "readers"],
    ["/desk", "code-readers"],
  ]);
});
