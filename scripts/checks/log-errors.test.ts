import { expect, test } from "bun:test";
import { checkSource } from "./log-errors";

const file = "service.ts";

test.each([
  'log.error("Failed", { id, error: error instanceof Error ? error.message : String(error) });',
  'log.error("Failed", { error: error instanceof Error ? error.message : "unknown" });',
  'logger("mail").warn("Failed", { error: String(error) });',
  'ctx.logger("mail").warn("Failed", { error: String(err) });',
  'searchLog.warn("Failed", { nested: { reason: cause.message } });',
  "log.warn(`Failed: ${error}`);",
  'warn("Failed", { error: String(error) });',
  'logError("Failed", { error: error instanceof Error ? error.message : String(error) });',
  "log.warn(`Failed: ${error.message}`);",
  'log.error("Failed", { error: errorMessage(error) });',
  'log.error("Failed", { error: message(error) });',
  'log.error("Failed", { errors: errors.map((error) => (error instanceof Error ? error.message : String(error))) });',
  'log.error("Failed", { error: result.reason instanceof Error ? result.reason.message : String(result.reason) });',
  'log.error("Failed", { stack: error.stack });',
  'log.error("Stopped", { error: String(result.reason) });',
  'log.error("Failed", { error, cause: error instanceof Error && error.cause instanceof Error ? error.cause.message : undefined });',
  'log.error("Failed", { cause: (error.cause as Error).message });',
  'log.error("Failed", { code: failure.code, error: failure.message });',
  'await trace.end({ context, status: "error", statusMessage: error instanceof Error ? error.message : "failed" });',
  'const decide = () => ({ action: "dead_letter", reason: error.message });',
  // The text was made a few lines earlier.
  'const decide = () => { const message = error instanceof Error ? error.message : String(error); return { action: "dead_letter", reason: message }; };',
  'const message = error.message; log.error("Failed", { message });',
  'const message = error.message.slice(0, 500); log.error("Failed", { error: message });',
  "const text = known ?? `Failed: ${error}`; log.error(text);",
  "try { save(); } catch (error) { const text = String(error); if (last) { await trace.end({ context, statusMessage: text }); } }",
])("refuses an error that became text before the log: %s", (source) => {
  const found = checkSource(file, source);
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ file, line: 1 });
  expect(found[0]?.message).toContain("errorText(");
});

test.each([
  'log.error("Failed", { id, error });',
  'log.error("Failed", { error: result.reason });',
  'log.error("Failed", { errors, stack: errorStack(error) });',
  'log.error("Failed", { error: errorText(error) });',
  // A refusal of a service is not an exception.
  'log.warn("Refused", { error: result.error.message });',
  'log.error("Failed", { name: error instanceof Error ? error.name : "unknown" });',
  'await trace.end({ context, status: "error", statusMessage: errorText(error) });',
  'const decide = () => ({ action: "dead_letter", reason: errorText(error) });',
  // Only the name is the same.
  'const message = error.message; const report = (message: string) => log.error("Failed", { message });',
  'const message = error.message; { const message = "fixed"; log.error("Failed", { message }); }',
  'const message = error.message; log.error("Failed", { message: "fixed", id: job.message });',
  // The text only decides what the entry says.
  'const code = error.message === "busy" ? "busy" : "failed"; log.error("Failed", { code });',
  'const code = /^(timeout|busy):/.exec(error.message)?.[1] ?? error.code; log.error("Failed", { code });',
  // It cannot see that a helper filled this text with a message.
  'log.error("Failed", { code: failed.error.code, error: failed.detail });',
  "return fail(err.badInput(error instanceof Error ? error.message : String(error)));",
  "Math.log(error instanceof Error ? error.message.length : 1);",
])("allows the error itself and other uses of its message: %s", (source) => {
  expect(checkSource(file, source)).toEqual([]);
});

test("names the line inside a call over several lines", () => {
  const source = ['log.error("Failed", {', "  id,", "  error: String(error),", "});"].join("\n");
  expect(checkSource(file, source).map(({ line }) => line)).toEqual([3]);
});
