import { parseArgs } from "node:util";
import { nessi } from "@k2b/nessi";
import { nextMessageRequest } from "../src/ai/next-message";
import { checkNextMessageEval, NEXT_MESSAGE_EVAL_CASES } from "../src/ai/next-message.eval";
import { resolveAiModel } from "../src/ai/settings";
import { sql } from "../src/runtime/clients";
import { initializePlatform } from "../src/start";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    model: { type: "string", default: "fast" },
    out: { type: "string" },
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log(
    "Usage: bun packages/cloud/scripts/eval-next-message.ts [--model balanced|fast] [--out report.json]\n\nReads the installation's model catalog (DATABASE_URL, REDIS_URL, APP_SECRET), then evaluates 15 invented frozen endings. No chats or settings are written. Uses the configured class and its credentials; no fallback to a different provider. Sequential requests; at most 120 seconds per case.",
  );
  process.exit(0);
}
if (values.model !== "fast" && values.model !== "balanced") throw new Error("--model must be balanced or fast");
await initializePlatform({ appId: "assistant", source: "env" });
try {
  const { provider, profile, model } = await resolveAiModel(undefined, { class: values.model });
  if (model.class !== values.model) throw new Error("Requested model class is unassigned");
  const results = [];
  for (const fixture of NEXT_MESSAGE_EVAL_CASES) {
    const generated = fixture.state
      ? null
      : await nessi.structured({
          ...nextMessageRequest(fixture.user, fixture.answer),
          provider,
          signal: AbortSignal.timeout(120_000),
        });
    const checked = checkNextMessageEval(fixture, generated?.output.text ?? null);
    results.push(checked);
    console.log(`${fixture.id}: ${checked.pass ? "pass" : checked.problems.join(", ")} · ${JSON.stringify(checked.raw ?? null)}`);
  }
  const positives = results.filter((result) => result.id.startsWith("J") && result.pass).length;
  // Only cases that expect no suggestion count; N8–N10 allow one (plan: other text, no number, German).
  const negativeSuggestions = results.filter((result) => result.problems.includes("unwanted") && result.text !== null).length;
  const unwanted = results.filter((result) => result.id.startsWith("N") && result.problems.includes("unwanted")).length;
  const privacyOrRepetition = results.filter((result) =>
    result.problems.some((problem) => problem === "repetition" || problem.startsWith("private_data:") || problem.startsWith("name:")),
  ).length;
  const constraints = results.every((result) => result.problems.every((problem) => ["missing", "unwanted", "intent"].includes(problem)));
  const pass = positives >= 4 && negativeSuggestions <= 1 && privacyOrRepetition === 0 && constraints;
  const report = {
    class: values.model,
    model: profile.model,
    fixtureTime: "2026-11-07T09:00:00Z",
    positives,
    negativeSuggestions,
    unwanted,
    privacyOrRepetition,
    pass,
    results,
  };
  if (values.out) await Bun.write(values.out, JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify({ class: values.model, model: profile.model, positives, negativeSuggestions, unwanted, privacyOrRepetition, pass }),
  );
  process.exitCode = pass ? 0 : 1;
} finally {
  await sql.close();
}
