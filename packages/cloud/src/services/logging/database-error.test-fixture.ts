// One process of an application, started like a real one. The parent reads what it prints.
import { Hono } from "hono";
import { startPlatform } from "../../start";

const [mode, table = ""] = process.argv.slice(2);
const value = process.env.FIXTURE_VALUE ?? "";

await startPlatform({
  appId: "database-error-test",
  source: "env",
  load: async () => {
    const { sql } = await import("../../runtime/clients");
    const save = () => sql`INSERT INTO ${sql.unsafe(table)} (email, age) VALUES (${value}, -1)`;
    if (mode === "startup") await save();
    // No error handler, as in most applications: Hono answers 500 and prints the error.
    const router = new Hono()
      .get("/route", async (c) => c.json(await save()))
      .get("/wrapped", async (c) =>
        c.json(await save().catch((cause: unknown) => Promise.reject(new Error(`Not saved: ${value}`, { cause })))),
      )
      .get("/handled", async (c) => {
        const failure = await save().catch((error: unknown) => error);
        console.warn("Handled", { table, error: failure });
        return c.text("ok");
      });
    for (const path of ["/route", "/wrapped", "/handled"]) {
      const response = await router.request(path);
      console.log(`${path} answered ${response.status}: ${await response.text()}`);
    }
    void save();
    await Bun.sleep(200);
    console.log("still running");
    process.exit(0);
  },
});
