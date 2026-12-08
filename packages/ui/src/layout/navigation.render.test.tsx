import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import { createNavigation, type NavigationOptions } from "./navigation-model";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-navigation-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: Navigation } = await import("./Navigation");
const items = () => [{ id: "inbox", label: "Inbox", href: "/inbox" }];
const render = (switcher?: NavigationOptions["switcher"]) =>
  renderToString(() => createComponent(Navigation, { navigation: createNavigation({ items, switcher }), label: "Mail" }));

describe("Navigation rendering", () => {
  test("server descriptions have stable targets outside the entry name, including a closed fold", () => {
    const html = renderToString(() =>
      createComponent(Navigation, {
        label: "Mail",
        navigation: createNavigation({
          items: () => [
            { id: "inbox", label: "Inbox", href: "/inbox", description: "Mail awaiting a reply" },
            {
              id: "more",
              label: "More",
              description: "Other folders",
              defaultExpanded: false,
              children: [{ id: "spam", label: "Spam", href: "/spam" }],
            },
          ],
        }),
      }),
    );
    const ids = [...html.matchAll(/aria-describedby="([^"]+)"/g)].map((match) => match[1]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(html).toContain(`<small id="${ids[0]}" aria-hidden="true">Mail awaiting a reply</small>`);
    expect(html).toContain(`<small id="${ids[1]}" aria-hidden="true">Other folders</small>`);
    expect(html).toContain('aria-expanded="false"');
  });
  test("renders the container switcher before the rows inside the landmark", () => {
    const html = render(() => ({ currentId: "team", label: "Team", icon: "ti-mail", switchLabel: "Switch mailbox" }));
    expect(html).toMatch(/<nav[^>]*>[\s\S]*k2b-sidebar-switcher__trigger[\s\S]*k2b-navigation__row[\s\S]*<\/nav>/);
    expect(html).toContain("Loading...");
    expect(html).toContain('href="/inbox"');
  });

  test("without a switcher the landmark contains only navigation rows", () => {
    const html = render();
    expect(html).not.toContain("k2b-sidebar-switcher");
    expect(html).not.toContain('role="dialog"');
    expect(html).toMatch(/<nav[^>]*><ul /);
    expect(html).toContain('href="/inbox"');
  });

  test("container context is explicit and independent of the current destination", () => {
    const navigation = createNavigation({
      items: () => [
        {
          id: "projects",
          label: "Projects",
          href: "/projects",
          context: true,
          children: [{ id: "work", label: "Work", href: "/projects/work", active: true }],
        },
        { id: "other", label: "Other", href: "/other", context: false },
        { id: "help", label: "Help", href: "/help" },
      ],
    });
    const html = renderToString(() => createComponent(Navigation, { navigation, label: "Workspace" }));
    expect(html).toContain('data-context="true"');
    expect(html).toContain('data-context="false"');
    expect(html.match(/data-context=/g)).toHaveLength(2);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(/<a\b[^>]*aria-current="page"[^>]*>/.exec(html)?.[0]).toContain('href="/projects/work"');
    expect(html).not.toContain("aria-disabled");
  });

  test("an unread row is marked for its stronger label weight, other rows are not", () => {
    const navigation = createNavigation({
      items: () => [
        { id: "new", label: "New answer", href: "/new", unread: true, status: { icon: "dot", label: "New answer" } },
        { id: "seen", label: "Seen", href: "/seen", unread: false, status: null },
      ],
    });
    const html = renderToString(() => createComponent(Navigation, { navigation, label: "Chats" }));
    expect(html.match(/data-unread/g)).toHaveLength(1);
    expect(/<div[^>]*data-unread[^>]*>[\s\S]*?<\/div>/.exec(html)?.[0]).toContain('href="/new"');
  });
});
