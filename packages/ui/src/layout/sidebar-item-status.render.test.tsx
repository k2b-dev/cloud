import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import type { AppWorkspaceSidebarItemStatusProps } from "./AppWorkspace";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-sidebar-status-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: AppWorkspace } = await import("./AppWorkspace");
const { AppWorkspaceSidebarItemStatus } = await import("./AppWorkspaceSidebarItemStatus");
const { LocaleProvider } = await import("../intl/locale");

const render = (status: AppWorkspaceSidebarItemStatusProps, locale = "en") =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(AppWorkspace.SidebarItem, {
          href: "/design",
          get meta() {
            return createComponent(AppWorkspace.SidebarItemStatus, status);
          },
          get children() {
            return createComponent(AppWorkspace.SidebarItemLabel, { children: "Design" });
          },
        });
      },
    }),
  );

const text = (html: string, className: string) => html.match(new RegExp(`class="${className}"[^>]*>([^<]*)<`))?.[1]?.trim();

describe("AppWorkspace.SidebarItemStatus", () => {
  test("the standalone export preserves the compound component", () => {
    expect(AppWorkspace.SidebarItemStatus).toBe(AppWorkspaceSidebarItemStatus);
  });
  test("renders an empty status without unread items, a mention, or muting", () => {
    // The empty element keeps the row's label on one line before the first count arrives.
    for (const status of [{}, { unread: 0 }, { unread: false }, { unread: -2 }, { unread: Number.NaN }]) {
      const html = render(status);
      expect(html).toMatch(/<span class="k2b-app-workspace__sidebar-status"[^>]*>(?:<!--[^>]*-->)*<\/span>/);
      expect(html).not.toContain("data-unread");
      expect(html).not.toContain("k2b-sr-only");
    }
  });

  test("attention is a warning dot with its phrase for screen readers, never a number, and reserves no count slot alone", () => {
    const html = render({ attention: "needs attention" });
    expect(html).toContain('data-attention="true"');
    expect(html).toContain('class="k2b-app-workspace__sidebar-status-attention"');
    expect(html).toContain(", needs attention<");
    expect(html).not.toContain("k2b-app-workspace__sidebar-status-unread");
    expect(html).not.toContain("k2b-app-workspace__sidebar-status-count");
    // With a count, the count keeps its own slot after the dot.
    const both = render({ unread: 2, attention: "needs attention" });
    expect(both).toContain("k2b-app-workspace__sidebar-status-unread");
    expect(both.indexOf("sidebar-status-attention")).toBeLessThan(both.indexOf("sidebar-status-unread"));
    expect(both).toContain(", 2 unread, needs attention<");
  });

  test("shows a count and caps what it shows and says at 99+", () => {
    const html = render({ unread: 3 });
    expect(html).toContain('data-unread="count"');
    expect(text(html, "k2b-app-workspace__sidebar-status-count")).toBe("3");
    expect(html).toContain(", 3 unread");

    // A backend that caps unread at 100 passes 100 for any larger number.
    for (const unread of [100, 1234]) {
      const many = render({ unread });
      expect(text(many, "k2b-app-workspace__sidebar-status-count")).toBe("99+");
      expect(many).toContain(", more than 99 unread<");
    }
  });

  test("shows a quiet dot for new activity without a count", () => {
    const html = render({ unread: true, muted: true });
    expect(html).toContain('data-unread="dot"');
    expect(html).toContain("k2b-app-workspace__sidebar-status-dot");
    expect(html).not.toContain("k2b-app-workspace__sidebar-status-count");
    expect(html).toContain("ti-bell-off");
    expect(html).toContain(", new activity, muted");
  });

  test("marks mentions with @ and an accented count", () => {
    const html = render({ unread: 2, mention: true });
    expect(text(html, "k2b-app-workspace__sidebar-status-mention")).toBe("@");
    expect(html).toContain('data-mention="true"');
    expect(html).toContain(", 2 unread, mentions you");
  });

  test("shows waiting items with their own phrase and keeps a muted zero", () => {
    const html = render({ waiting: { count: 3, label: "3 waiting" } });
    expect(html).toContain('data-waiting="count"');
    expect(html).not.toContain("data-unread=");
    expect(text(html, "k2b-app-workspace__sidebar-status-count")).toBe("3");
    expect(html).toContain(", 3 waiting");
    expect(html).not.toContain(" unread");

    const zero = render({ waiting: { count: 0, label: "Nothing waiting" } });
    expect(zero).toContain('data-waiting="zero"');
    expect(text(zero, "k2b-app-workspace__sidebar-status-count")).toBe("0");
    expect(zero).toContain(", Nothing waiting");
  });

  test("keeps the unread slot without unread items", () => {
    const html = render({ mention: true });
    expect(html).toContain('<span class="k2b-app-workspace__sidebar-status-unread" aria-hidden="true"></span>');
    expect(html).not.toContain("data-unread=");
  });

  test("keeps the visible marks out of the accessible name and inside the row link", () => {
    const html = render({ unread: 5, mention: true, muted: true });
    const marks = html.match(/class="k2b-app-workspace__sidebar-status-(muted|mention|unread)"[^>]*>/g) ?? [];
    expect(marks).toHaveLength(3);
    for (const mark of marks) expect(mark).toContain('aria-hidden="true"');
    // A muted item marks itself, so its label and count stay quiet.
    expect(html).toContain('data-muted="true"');
    expect(render({ unread: 5 })).not.toContain("data-muted");
    expect(html).toMatch(/<a [^>]*href="\/design"[\s\S]*k2b-sr-only[\s\S]*<\/a>/);
  });

  test("describes the state in German", () => {
    expect(render({ unread: 4, mention: true, muted: true }, "de")).toContain(", 4 ungelesen, persönliche Erwähnung, stummgeschaltet");
    expect(render({ unread: true }, "de")).toContain(", neue Aktivität");
    expect(render({ unread: 100 }, "de")).toContain(", mehr als 99 ungelesen");
  });
});
