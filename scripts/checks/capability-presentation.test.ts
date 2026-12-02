import { expect, test } from "bun:test";
import { z } from "zod";
import { compileCapabilities } from "../../packages/cloud/src/_internal/capabilities";
import { defineCapabilities } from "../../packages/cloud/src/contracts/capabilities";
import { missingWidgetSettingLabels } from "./capability-presentation";

const manifest = compileCapabilities(
  "fixture",
  defineCapabilities({
    protocolVersion: 2,
    queries: {
      overview: {
        title: "Overview",
        description: "Read an overview.",
        input: z
          .object({
            period: z.enum(["day", "week"]).optional().describe("Period."),
            active: z.boolean().optional().describe("Active only."),
          })
          .strict(),
        data: z.object({}).strict(),
        openWorld: false,
        widget: {
          sizes: ["small"],
          settings: { period: { label: "Period", options: { day: "Day", week: "Week" } }, active: { label: "Active" } },
        },
        run: async () => ({ ok: true, data: { data: {} } }),
      },
    },
  }),
).manifest;

test("built-in widget Queries require every setting and option label in each shipped locale", () => {
  expect(
    missingWidgetSettingLabels(manifest, { queries: { overview: { title: "Translated", description: "Translated description." } } }),
  ).toEqual([
    "queries.overview.widget.settings.period.label",
    "queries.overview.widget.settings.period.options.day",
    "queries.overview.widget.settings.period.options.week",
    "queries.overview.widget.settings.active.label",
  ]);
  expect(
    missingWidgetSettingLabels(manifest, {
      queries: { overview: { widget: { settings: { period: { label: "Translated period", options: { day: "Translated day" } } } } } },
    }),
  ).toEqual(["queries.overview.widget.settings.period.options.week", "queries.overview.widget.settings.active.label"]);
  expect(
    missingWidgetSettingLabels(manifest, {
      queries: {
        overview: {
          widget: {
            settings: {
              period: { label: "Translated period", options: { day: "Translated day", week: "Translated week" } },
              active: { label: "Translated active" },
            },
          },
        },
      },
    }),
  ).toEqual([]);
});
