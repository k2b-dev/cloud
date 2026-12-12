import { Database } from "bun:sqlite";
import { z } from "zod";
import { checkStatement } from "./sql-check";

/** SQLite's memory in this process: compiling a query never needs more, and a query built to grow stops here. */
const SQL_CHECK_HEAP_BYTES = 64 * 1024 ** 2;

const Input = z.object({
  sources: z.array(z.object({ name: z.string(), columns: z.array(z.string()) })),
  statement: z.string(),
});

// Dedicated subprocess: the parent sends the query on stdin and kills the process at its time bound.
const limit = new Database(":memory:");
limit.query(`PRAGMA hard_heap_limit = ${SQL_CHECK_HEAP_BYTES}`).get();
limit.close();
try {
  console.log(JSON.stringify(checkStatement(Input.parse(JSON.parse(await Bun.stdin.text())))));
} catch (error) {
  console.log(JSON.stringify({ ok: false, message: error instanceof Error ? error.message : "check failed" }));
}
