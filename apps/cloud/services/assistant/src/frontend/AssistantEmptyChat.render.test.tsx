import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "assistant-empty-chat-"));
const serovalLink = resolve(import.meta.dir, "../../node_modules/seroval");
const createdSerovalLink = !existsSync(serovalLink);
if (createdSerovalLink) symlinkSync(resolve(import.meta.dir, "../../../../../../packages/cloud/node_modules/seroval"), serovalLink, "dir");
registerSsrTestPlugin({ dev: true, rootDir: root });

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  if (createdSerovalLink) unlinkSync(serovalLink);
});

const { default: AssistantEmptyChat, assistantStarterActions } = await import("./AssistantEmptyChat");

describe("Assistant empty chat", () => {
  test("centers one composer and editable starter actions", () => {
    const html = renderToString(() =>
      createComponent(AssistantEmptyChat, {
        composer: "Shared composer",
        onStarter: () => undefined,
      }),
    );

    expect(html).toContain("What should we work on?");
    expect(html).toContain("Shared composer");
    for (const starter of assistantStarterActions) {
      expect(html).toContain(starter.label);
      expect(starter.prompt.length).toBeGreaterThan(0);
    }
  });

  test("leaves out the suggestions where no starter is offered and shows the given control", () => {
    const html = renderToString(() =>
      createComponent(AssistantEmptyChat, {
        composer: "Shared composer",
        rowEnd: "All chats control",
      }),
    );

    expect(html).not.toContain("assistant-starters");
    for (const starter of assistantStarterActions) expect(html).not.toContain(starter.label);
    expect(html).toContain("All chats control");
  });
});
