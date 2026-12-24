import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { AiProject } from "@k2b/cloud/ai";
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

const project = {
  id: "project123",
  shortId: "project123",
  name: "Support",
  description: "Shared support context",
  icon: "ti ti-folders",
  instructions: "",
  defaultModel: null,
  permission: "read",
  revision: 1,
  createdAt: "2026-08-15T08:00:00.000Z",
  updatedAt: "2026-08-15T08:00:00.000Z",
} satisfies AiProject;

describe("Assistant empty chat", () => {
  test("centers one composer, a Project companion, and editable starter actions", () => {
    const html = renderToString(() =>
      createComponent(AssistantEmptyChat, {
        composer: "Shared composer",
        projects: [project],
        selectedProjectId: project.id,
        onChooseProject: () => undefined,
        onStarter: () => undefined,
      }),
    );

    expect(html).toContain("What should we work on?");
    expect(html).toContain("Shared composer");
    expect(html).toContain("Support");
    // The visible choice is the button's name (label in name); the purpose is its description.
    const trigger = /<button[^>]*assistant-start-project-trigger[^>]*>/.exec(html)?.[0] ?? "";
    expect(trigger).toContain('title="Choose a Project for this chat"');
    expect(trigger).not.toContain("aria-label");
    for (const starter of assistantStarterActions) {
      expect(html).toContain(starter.label);
      expect(starter.prompt.length).toBeGreaterThan(0);
    }
  });

  test("labels an unassigned chat honestly", () => {
    const html = renderToString(() =>
      createComponent(AssistantEmptyChat, {
        composer: "Shared composer",
        projects: [project],
        selectedProjectId: null,
        onChooseProject: () => undefined,
        onStarter: () => undefined,
      }),
    );

    expect(html).toContain("No Project");
    expect(html).toContain("ti ti-folder");
    expect(html).toContain("assistant-start-project-trigger");
    expect(html).toContain('data-size="xs"');
    expect(html).toContain('data-variant="ghost"');
  });

  test("leaves out the suggestions where no starter is offered and ends the row with the given control", () => {
    const html = renderToString(() =>
      createComponent(AssistantEmptyChat, {
        composer: "Shared composer",
        projects: [project],
        selectedProjectId: null,
        onChooseProject: () => undefined,
        rowEnd: "All chats control",
      }),
    );

    expect(html).not.toContain("assistant-starters");
    for (const starter of assistantStarterActions) expect(html).not.toContain(starter.label);
    const row = html.slice(html.indexOf('class="assistant-start-project"'));
    expect(row.indexOf("No Project")).toBeLessThan(row.indexOf("All chats control"));
  });
});
