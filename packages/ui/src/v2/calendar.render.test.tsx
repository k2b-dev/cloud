import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-calendar-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { Calendar } = await import("./index");

test("the server sends a complete month, real event links, a single day tab stop and today's empty agenda section", () => {
  const html = renderToString(() =>
    createComponent(Calendar, {
      month: "2026-12",
      today: "2026-12-15",
      timeZone: "America/New_York",
      weekStart: 0,
      onMonthChange: () => {},
      events: [{ id: "a", start: "2026-12-18T02:30Z", title: "Order <A>", href: "/orders/a", icon: "truck", tone: "amber" }],
      renderEvent: (event) => `Open ${event.title}`,
      empty: "Nothing scheduled",
      toolbar: "All orders",
    }),
  );
  expect(html).toContain("December 2026");
  expect(html).toContain("All orders");
  expect(html).toContain('aria-label="Sunday"');
  expect(html.match(/data-day="[^"]+"/g)?.[0]).toBe('data-day="2026-11-29"');
  expect(html.match(/role="gridcell"/g)).toHaveLength(35);
  expect(html.match(/data-day="[^"]+"[^>]*tabindex="0"/gi)).toHaveLength(1);
  expect(html).toContain('aria-current="date"');
  expect(html).toContain("Nothing scheduled");
  expect(html).toContain("09:30");
  expect(html).toContain('href="/orders/a"');
  expect(html).toContain('data-name="truck"');
  expect(html).toContain("--k2-data-amber");
  expect(html).toContain("Open Order &lt;A");
});
