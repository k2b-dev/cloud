import { afterAll, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

setSystemTime(new Date("2026-12-10T12:00:00Z"));
afterAll(() => setSystemTime());
registerSsrTestPlugin({ dev: true, rootDir: mkdtempSync(resolve(tmpdir(), "ui-date-disabled-")) });
const { DateInput, DateTimeInput, Field, Input } = await import("./index");

test("the server disables text, calendar and hidden date value, from the prop or the field", () => {
  for (const inherited of [false, true]) {
    const html = renderToString(() =>
      createComponent(Field, {
        label: "Delivery",
        name: "delivery",
        disabled: inherited,
        get children() {
          return createComponent(DateInput, { value: "2026-12-15", disabled: !inherited });
        },
      }),
    );
    expect(html.match(/<input[^>]*disabled[^>]*>/g)?.length).toBe(2);
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain("data-disabled");
  }
});

test("field context locks other controls and both date-time parts before hydration", () => {
  const date = renderToString(() =>
    createComponent(Field, {
      disabled: true,
      name: "appointment",
      label: "Appointment",
      get children() {
        return createComponent(DateTimeInput, { value: "2026-12-15T10:00" });
      },
    }),
  );
  expect(date.match(/<input[^>]*disabled[^>]*>/g)?.length).toBe(3);
  expect(
    renderToString(() =>
      createComponent(Field, {
        disabled: true,
        label: "Project",
        get children() {
          return createComponent(Input, { value: "Aurora", disabled: false });
        },
      }),
    ),
  ).toMatch(/<input[^>]*disabled/);
});
