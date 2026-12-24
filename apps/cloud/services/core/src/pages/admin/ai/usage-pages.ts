import type { AiUsageGroup, AiUsagePage } from "@k2b/cloud/ai/admin";
import { coreClient } from "@k2b/cloud/clients/core";
import type { AiUsageData } from "./insight-data";
import { createAiTable } from "./table-pages";

export type GroupTable = "users" | "models" | "apps" | "workflows";
type UsageTable = GroupTable | "runs" | "feedback" | "launches";
export const groupKey = (row: AiUsageGroup) => JSON.stringify([row.id, row.providerModel ?? null]);

/** Each table continues from its own server batch. Only the period and filters are shared. */
export function createUsageView({ report, view, compare }: AiUsageData) {
  const read = async (table: UsageTable, page: number, perPage: number, signal: AbortSignal) => {
    const response = await coreClient.admin.core["ai-usage"].report[":table"].$get(
      {
        param: { table },
        query: { ...report.query, until: report.until, page: String(page), perPage: String(perPage) },
      },
      { init: { signal } },
    );
    if (!response.ok) return { status: response.status };
    return response.json();
  };
  const groups = (name: GroupTable, initial: AiUsagePage<AiUsageGroup>) =>
    createAiTable(initial, groupKey, async (page, signal) => {
      const result = await read(name, page, initial.perPage, signal);
      if ("status" in result || result.table === name) return result;
      throw new Error("Unexpected usage group");
    });
  switch (view.kind) {
    case "overview": {
      const apps = groups("apps", view.apps);
      const workflows = groups("workflows", view.workflows);
      const launches = createAiTable(
        view.launches,
        (row) => row.appId,
        async (page, signal) => {
          const result = await read("launches", page, view.launches.perPage, signal);
          if ("status" in result || result.table === "launches") return result;
          throw new Error("Unexpected launches");
        },
      );
      return { ...view, apps, workflows, launches, denied: () => apps.denied() || workflows.denied() || launches.denied() };
    }
    case "comparisons": {
      const rows = groups(compare, view.rows);
      return { ...view, rows, denied: rows.denied };
    }
    case "feedback": {
      const feedback = createAiTable(
        view.feedback,
        (row) => row.id,
        async (page, signal) => {
          const result = await read("feedback", page, view.feedback.perPage, signal);
          if ("status" in result || result.table === "feedback") return result;
          throw new Error("Unexpected feedback");
        },
      );
      return { ...view, feedback, denied: feedback.denied };
    }
    case "runs": {
      const runs = createAiTable(
        view.runs,
        (row) => `${row.kind}:${row.id}`,
        async (page, signal) => {
          const result = await read("runs", page, view.runs.perPage, signal);
          if ("status" in result || result.table === "runs") return result;
          throw new Error("Unexpected runs");
        },
      );
      return { ...view, runs, denied: runs.denied };
    }
  }
}

export type UsageGroups = Extract<ReturnType<typeof createUsageView>, { kind: "comparisons" }>["rows"];
