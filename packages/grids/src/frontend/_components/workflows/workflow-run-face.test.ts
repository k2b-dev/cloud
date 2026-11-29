import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import type { PublicTable } from "../../../api/public-dto";
import type { PublicWorkflow } from "../workspace/workspace-public-state-model";
import { durationText, runStateMark, runTimeText, runTone, workflowSentence } from "./workflow-run-face";

beforeAll(() => setSystemTime(new Date(2026, 10, 25, 10, 0)));
afterAll(() => setSystemTime());

test("a duration reads as the page's number with its SI symbol, and nothing while it is not done", () => {
  expect(durationText(2_640, "de")).toBe("2,6 s");
  expect(durationText(340, "de")).toBe("340 ms");
  expect(durationText(180_000, "de")).toBe("3 min");
  expect(durationText(12_400, "en")).toBe("12 s");
  expect(durationText(null, "de")).toBe("–");
  expect(durationText(-5, "de")).toBe("–");
});

test("a run's start reads as its time today, 'gestern' yesterday, and its day before", () => {
  expect(runTimeText(new Date(2026, 10, 25, 9, 57).toISOString(), "de")).toBe("09:57");
  expect(runTimeText(new Date(2026, 10, 24, 18, 2).toISOString(), "de")).toBe("gestern");
  expect(runTimeText(new Date(2026, 10, 20, 8, 0).toISOString(), "de")).toBe("20.11.");
});

test("a run's state is its mark, named by its word", () => {
  expect(runStateMark("failed", "de")).toMatchObject({ icon: "alert-circle", label: "Fehlgeschlagen" });
  expect(runStateMark("succeeded", "de")).toMatchObject({ icon: "check", label: "Erfolgreich" });
});

test("a run's dot is green where it went well, red where it failed, amber where a person must look", () => {
  expect(runTone("succeeded")).toBe("ok");
  expect(runTone("failed")).toBe("bad");
  expect(runTone("needs_attention")).toBe("warn");
  expect(runTone("waiting")).toBe("warn");
  expect(runTone("running")).toBeUndefined();
  expect(runTone("canceled")).toBeUndefined();
});

test("the head's sentence says when the workflow starts and what it does", () => {
  const tables = [{ id: "T1", name: "Aufträge" }] as unknown as PublicTable[];
  const workflow = {
    description: "Erzeugt die Rechnung.",
    plan: { triggers: [{ kind: "recordEvent" }] },
  } as unknown as PublicWorkflow;
  expect(
    workflowSentence(
      workflow,
      { schedule: null, recordEvents: [{ tableId: "T1", event: "updated", hasFilter: true, state: "active" }] },
      tables,
      "de",
    ),
  ).toBe("Startet, wenn ein Datensatz in Aufträge geändert wird und zum Filter passt · Erzeugt die Rechnung.");
  // before its triggers are read the plan names their kind; without any it starts by hand
  expect(workflowSentence(workflow, null, tables, "de")).toBe("Datensatzereignis · Erzeugt die Rechnung.");
  expect(
    workflowSentence({ ...workflow, description: null, plan: { triggers: [] } } as unknown as PublicWorkflow, null, tables, "de"),
  ).toBe("Startet nur von Hand");
});
