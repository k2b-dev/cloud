import { expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import "../ssr-test-plugin";

const { LocaleProvider } = await import("@k2b/ui");
const { WorkflowAutomaticTriggerState } = await import("./WorkflowAutomaticTriggerState");

test.each([
  ["en", "Needs attention", "Correct the cron expression or time zone"],
  ["de", "Prüfung erforderlich", "Korrigiere den Cron-Ausdruck oder die Zeitzone"],
])("renders rejected schedule configuration in %s without broker details", (locale, title, action) => {
  const html = renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(WorkflowAutomaticTriggerState, {
          state: {
            schedule: {
              cron: "0 3 * * 7",
              timezone: "UTC",
              state: "degraded",
              nextRunAt: null,
              problem: "schedule.configuration_invalid",
            },
            recordEvents: [],
          },
          tables: [],
        });
      },
    }),
  );
  expect(html).toContain(title);
  expect(html).toContain(action);
  expect(html).not.toContain("schedule.configuration_invalid");
  expect(html).not.toContain("grids:workflow:");
  expect(html).not.toContain("pattern is invalid");
  if (locale === "de") expect(html).not.toContain("The schedule configuration was rejected");
});
