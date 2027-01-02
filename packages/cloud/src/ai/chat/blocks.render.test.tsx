import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Lexer } from "marked";
import { type Accessor, createComponent, createRoot, createSignal, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";
import { CodeCheckResultSchema } from "../../code/checker-contract";
import { aiAttachmentMarker } from "../attachments";
import type { AiActiveTurn } from "../client/projection";
import { CloudAiSurveyInputSchema, CloudAiTextEditorInputSchema } from "../default-tool-contracts";
import type { AiTurnBlock } from "../protocol";
import type { AiStoredMessage } from "../types";
import type { AiTurnPhase } from "./turn-layout";

const root = mkdtempSync(resolve(tmpdir(), "cloud-capability-block-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { toolActionCard } = await import("./action-card");
const { legacyOutcomeWords } = await import("./tool-action-words");
const { ApprovalDetails } = await import("../../approvals/ui");
const renderApprovalDetails = (value: AiTurnBlock, locale = "en") => {
  if (value.kind !== "tool") throw new Error("tool block missing");
  const card = toolActionCard(value, { locale, timeZone: "UTC", outcome: legacyOutcomeWords(value, locale, "UTC") });
  return renderToString(() => createComponent(ApprovalDetails, { card }));
};
const quietReceipt = (html: string) =>
  (html.match(/<p class="k2b-notice-card__description"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? "").replace(/<[^>]*>/g, "");

const { AiReaderTimeZoneProvider } = await import("./action-sentences");
const { AiTurnBlockView } = await import("./blocks");
const { capabilityResultView } = await import("../result-view");
const { cardToolResult, chartToolResult } = await import("../gustav-views");
const { AiChatActionsProvider } = await import("./message-actions");
const { createAiChatTimeline } = await import("./presentation");
const { AiTurnView } = await import("./turn-view");
const { layoutAiTurn } = await import("./turn-layout");
const { createAiToolDisclosureState } = await import("./tool-disclosure");
const { CloudSurveyBlock, CloudTextEditorBlock } = await import("./visual-tools");
const { Chat, LocaleProvider } = await import("@k2b/ui");
const { ViewFrame } = await import("./capability-view");
const { useBlockFrame } = await import("../../blocks/block-actions");

const hasOpenDetails = (html: string): boolean => /<details\b[^>]*\sopen(?:=""|(?=[\s>]))/.test(html);
const hasOpenDetailsContaining = (html: string, text: string): boolean => {
  const textIndex = html.indexOf(text);
  const detailsIndex = html.lastIndexOf("<details", textIndex);
  const tagEnd = html.indexOf(">", detailsIndex);
  return detailsIndex >= 0 && tagEnd > detailsIndex && /\sopen(?:=""|(?=[\s>]))/.test(html.slice(detailsIndex, tagEnd + 1));
};

const renderSegment = (
  blocks: AiTurnBlock[],
  options: { phase?: AiTurnPhase; disclosureState?: ReturnType<typeof createAiToolDisclosureState>; workedMs?: number } = {},
) => {
  const phase = options.phase ?? "completed";
  return renderToString(() =>
    createComponent(AiTurnView, {
      segment: () => ({
        id: "ai-turn:turn-1:0",
        turnId: "turn-1",
        phase,
        layout: layoutAiTurn(blocks, { phase }),
        earlier: false,
        duration: () => (options.workedMs === undefined ? null : { workedMs: options.workedMs, waitingMs: null }),
      }),
      disclosureState: options.disclosureState ?? createAiToolDisclosureState(),
    }),
  );
};

const block = (status: "running" | "awaiting_approval" | "completed" | "failed"): AiTurnBlock => ({
  id: "tool-call-1",
  kind: "tool",
  callId: "call-1",
  name: "contacts__query__list",
  args: { limit: 10 },
  status,
  result: status === "running" || status === "awaiting_approval" ? undefined : { data: [] },
  isError: status === "failed",
  approval:
    status === "awaiting_approval"
      ? { message: "Contacts: List contacts\nReview the validated arguments below before running this Action.", allowAlways: false }
      : undefined,
  presentation: {
    kind: "capability",
    appId: "contacts",
    appName: "Contacts",
    appIcon: "ti ti-address-book",
    appAccent: "#0f766e",
    title: "List contacts",
    capabilityKind: "query",
  },
});

describe("Gustav's own charts", () => {
  const revenue = {
    kind: "bar",
    title: "Revenue per month",
    subtitle: "EUR, 2026",
    data: [
      { label: "Jan", value: 1200 },
      { label: "Feb", value: 980 },
    ],
  };
  const chartBlock = (result: unknown): AiTurnBlock => ({
    id: "tool-chart",
    kind: "tool",
    callId: "chart-1",
    name: "chart",
    args: revenue,
    status: "completed",
    result,
    view: capabilityResultView(result) ?? undefined,
  });
  test("a chart with a bound view starts at its own title", () => {
    const html = renderToString(() => createComponent(AiTurnBlockView, { block: chartBlock(chartToolResult(revenue)), turnId: "turn-1" }));
    expect(html).toContain('class="cloud-capability-view"');
    // No origin line above the block (Feinschliff v3): the chart's own head carries its title and actions.
    expect(html).not.toContain("<strong>Gustav</strong>");
    expect(html).not.toContain('aria-label="Open large"');
    expect(html.split("Revenue per month").length - 1).toBeGreaterThan(0);
    expect(html).toContain('data-kind="Chart"');
    expect(html).not.toContain("data-chat-approval");
    // No step row of its own above the view.
    expect(html).not.toContain("k2b-chat-activity");
  });
  test("a line over numbered steps never suggests dates or a calendar range", () => {
    const input = {
      kind: "line",
      title: "Steps",
      series: [
        {
          label: "Score",
          data: [
            { x: 1, y: 3 },
            { x: 21, y: 29 },
            { x: 33, y: 48 },
          ],
        },
      ],
    };
    const block = { ...chartBlock(chartToolResult(input)), args: input };
    const html = renderToString(() => createComponent(AiTurnBlockView, { block, turnId: "turn-1" }));
    expect(html).toContain('data-kind="Chart"');
    expect(html).not.toContain("cloud-chart-summary");
    expect(html).not.toContain("15 days");
  });
  test("an older stored chart without a view keeps its own drawing", () => {
    const html = renderToString(() => createComponent(AiTurnBlockView, { block: chartBlock({ displayed: true }), turnId: "turn-1" }));
    expect(html).not.toContain("cloud-capability-view");
    expect(html).toContain("Revenue per month");
  });
});

test("an answer that cannot be read as Markdown shows as it was written, alone and in its turn", () => {
  const reader = spyOn(Lexer.prototype, "blockTokens").mockImplementation(() => {
    throw new Error("Not readable");
  });
  try {
    const answer: AiTurnBlock = {
      id: "answer",
      kind: "text",
      text: "**Two** [sources](https://example.test/a)\n\n<img src=x onerror=alert(1)>",
    };
    const html = "<p>**Two** [sources](https://example.test/a)<br /><br />&lt;img src=x onerror=alert(1)&gt;</p>";
    expect(renderToString(() => createComponent(AiTurnBlockView, { block: answer, turnId: "turn-1" }))).toContain(html);
    expect(renderSegment([answer])).toContain(html);
  } finally {
    reader.mockRestore();
  }
});

describe("capability tool presentation", () => {
  test("a result shows the view the server bound, and an old table converts on read; unknown, unbound and failed results show none", () => {
    // The server binds `view` on every completed result (`capabilityResultView`); an old stored `presentation` converts there.
    const render = (result: unknown, failed = false) => {
      const completed = block(failed ? "failed" : "completed");
      if (completed.kind !== "tool") throw new Error("tool expected");
      completed.result = result;
      completed.view = capabilityResultView(result) ?? undefined;
      return renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));
    };
    const presentation = { kind: "table", rowsPath: [], columns: [{ path: ["name"], label: "Name" }] };
    const many = Array.from({ length: 101 }, (_, index) => ({ name: `item-${index}` }));
    const shown = render({ data: many, presentation });
    expect(shown).toContain("<table");
    expect(shown).toContain("item-99");
    expect(render({ data: [], presentation: { ...presentation, kind: "future" } })).not.toContain("<table");
    expect(render({ data: {}, presentation })).not.toContain("<table");
    expect(render({ data: many, presentation }, true)).not.toContain("<table");
  });
  test("an old table keeps exact decimals and its safe row links", () => {
    const completed = block("completed");
    if (completed.kind !== "tool") throw new Error("tool expected");
    completed.result = {
      data: { rows: [{ values: { amount: "12345678901234567890.123400" }, links: [{ rel: "open", href: "/app/grids/Base01" }] }] },
      presentation: {
        kind: "table",
        rowsPath: ["rows"],
        columns: [{ path: ["values", "amount"], label: "Amount", format: "number" }],
        rowLinksPath: ["links"],
      },
      page: { hasMore: true },
      summary: "Query preview",
    };
    completed.view = capabilityResultView(completed.result) ?? undefined;
    const html = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));
    expect(html).toContain("12345678901234567890.123400");
    expect(html).toContain("<table");
    expect(html).toContain('href="/app/grids/Base01"');
  });
  test("renders compact capability rows with only the capability title", () => {
    for (const status of ["running", "completed", "failed"] as const) {
      const html = renderToString(() => createComponent(AiTurnBlockView, { block: block(status), turnId: "turn-1" }));
      expect(html).toContain("List contacts");
      expect(html).not.toContain("Contacts: List contacts");
      expect(html).toContain("ti-address-book");
      if (status !== "failed") expect(html).not.toContain("<small>");
      expect(html).toContain("--k2b-chat-activity-accent:#0f766e");
    }
  });

  test("renders structured tool input and responses as full-width data previews", () => {
    const completed = block("completed");
    if (completed.kind !== "tool") throw new Error("tool block missing");
    completed.args = {
      mailboxId: "5guDsC",
      read: true,
      target: { conversationId: "nTf34n", sourceFolderId: "dScSu4" },
      fourth: 4,
      fifth: 5,
      sixth: 6,
      seventh: 7,
      eighth: 8,
      ninth: 9,
    };
    completed.result = {
      data: { conversationId: "nTf34n", commands: [{ state: "queued" }] },
      refs: [],
      links: [],
    };

    const html = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));

    expect(html.match(/class="k2b-content-structured-data w-full"/g)?.length).toBe(2);
    expect(html).toContain('data-body-inset="false"');
    expect(html).toContain('class="flex w-full min-w-0 flex-col gap-2"');
    expect(html).not.toContain("ml-6");
    expect(html).not.toContain("max-w-xl");
    expect(html).toContain('<p class="mb-1 text-[10px] font-medium uppercase tracking-wide text-dimmed">Input</p>');
    expect(html).toContain('<p class="mb-1 text-[10px] font-medium uppercase tracking-wide text-dimmed">Response</p>');
    expect(html).not.toContain("k2b-content-structured-data__title");
    expect(html).toContain("1 more row hidden");
    expect(html).toContain("View raw");
    expect(html).toContain("mailboxId");
    expect(html).toContain("commands");
  });

  test.each([
    {
      name: "web_search",
      args: { query: "Cloud platform" },
      result: [{ title: "Cloud", url: "https://cloud.example/docs" }],
      content: "cloud.example",
      bodyClass: "max-h-56 w-full min-w-0",
    },
    {
      name: "web_extract",
      args: { url: "https://cloud.example/docs" },
      result: { title: "Cloud docs", url: "https://cloud.example/docs", description: "Application platform." },
      content: "Application platform.",
      bodyClass: "flex w-full min-w-0",
    },
  ])("renders completed $name results full-width without an activity inset", ({ name, args, result, content, bodyClass }) => {
    const completed: AiTurnBlock = {
      id: `${name}-call`,
      kind: "tool",
      callId: `${name}-1`,
      name,
      args,
      status: "completed",
      result,
    };

    const html = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));

    expect(html).toContain('data-body-inset="false"');
    expect(html).toContain(bodyClass);
    expect(html).toContain(content);
    expect(html).not.toContain("max-w-xl");
    expect(hasOpenDetails(html)).toBe(true);
  });

  test("renders internal discovery results as readable tool lists instead of JSON", () => {
    const completed: AiTurnBlock = {
      id: "search-tools-call",
      kind: "tool",
      callId: "search-tools-1",
      name: "search_tools",
      args: { query: "tag mail" },
      status: "completed",
      result: {
        tools: [
          {
            name: "mail__action__conversation_dot_tag_dot_change",
            title: "Change conversation tags",
            description: "Add or remove mailbox tags.",
            kind: "action",
            appId: "mail",
          },
        ],
      },
    };

    const html = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));

    expect(html).toContain("Search tools: tag mail");
    expect(html).toContain("Change conversation tags");
    expect(html).toContain("Add or remove mailbox tags.");
    expect(html).toContain(">mail</span>");
    expect(html).toContain(">·</span>");
    expect(html).toContain("min-w-0 flex-1 truncate text-dimmed");
    expect(html).not.toContain("bg-zinc-100/70");
    expect(html).not.toContain(">Input</p>");
    expect(html).not.toContain(">Response</p>");
    expect(html).not.toContain("k2b-content-structured-data");
    expect(hasOpenDetails(html)).toBe(false);

    const german = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(AiTurnBlockView, {
            block: { ...completed, result: { tools: [] }, args: {} },
            turnId: "turn-1",
          });
        },
      }),
    );
    expect(german).toContain("Werkzeuge suchen: Werkzeuge");
    expect(german).toContain("0 gefunden");
    expect(german).toContain("Keine Werkzeuge gefunden.");
  });

  test("renders a loaded Skill with only its name and description", () => {
    const completed: AiTurnBlock = {
      id: "load-skill-call",
      kind: "tool",
      callId: "load-skill-1",
      name: "load_skill",
      args: { name: "skill-creator" },
      status: "completed",
      result: {
        name: "skill-creator",
        description: "Create or update a reusable Skill.",
        revision: 4,
        instructions: "Secret renderer noise",
        mount: "/skills/skill-creator",
        files: ["/skills/skill-creator/SKILL.md"],
      },
    };

    const html = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));

    expect(html).toContain("Loaded skill skill-creator");
    expect(html).toContain("Create or update a reusable Skill.");
    expect(html).toContain("ti-sparkles");
    expect(html).not.toContain("Secret renderer noise");
    expect(html).not.toContain("/skills/skill-creator");
    expect(html).not.toContain(">Input</p>");
    expect(html).not.toContain(">Response</p>");
    expect(html).not.toContain("k2b-content-structured-data");
    expect(hasOpenDetails(html)).toBe(false);
  });

  test("uses provider-authored capability summaries and semantic links", () => {
    const completed = block("completed");
    if (completed.kind !== "tool") throw new Error("tool block missing");
    completed.result = {
      data: { conversationId: "nTf34n", tags: ["#foo"] },
      summary: "Tagged mail with #foo",
      refs: [{ type: "mail.conversation", id: "nTf34n" }],
      links: [{ rel: "open", href: "/app/mail/5guDsC?conversation=nTf34n" }],
    };

    const html = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));

    expect(html).toContain("Tagged mail with #foo");
    expect(html).not.toContain(">List contacts</strong>");
    expect(html).not.toContain("mail.conversation:nTf34n");
    expect(html).toContain('href="/app/mail/5guDsC?conversation=nTf34n"');
    expect(html).toMatch(/class="k2b-button ai-chat-result-link\s*"/);
    expect(html).not.toContain(">Input</p>");
    expect(html).not.toContain(">Response</p>");
    expect(html).not.toContain("k2b-content-structured-data");
    expect(hasOpenDetails(html)).toBe(false);
  });

  test("shows only the canonical capability error in a compact row", () => {
    const failed = block("failed");
    if (failed.kind !== "tool") throw new Error("tool block missing");
    failed.result = "VALIDATION_FAILED: Capability input did not match the registered schema Input issues: mailboxId: Must be a stable ID";

    const html = renderToString(() => createComponent(AiTurnBlockView, { block: failed, turnId: "turn-1" }));

    expect(html).toContain("List contacts failed");
    expect(html).toContain("mailboxId: Must be a stable ID");
    expect(html).toContain('data-tone="danger"');
    expect(html).not.toContain(">Input</p>");
    expect(html).not.toContain(">Response</p>");
    expect(hasOpenDetails(html)).toBe(false);
  });

  test("does not turn malformed historical capability links into navigation", () => {
    const completed = block("completed");
    if (completed.kind !== "tool") throw new Error("tool block missing");
    completed.result = {
      data: { conversationId: "nTf34n" },
      summary: "Loaded conversation",
      links: [{ rel: "open", href: "//example.test/escape", title: "Open" }],
    };

    const html = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));

    expect(html).toContain("Loaded conversation");
    expect(html).not.toContain("example.test");
  });

  test.each([
    ["list_apps", {}, { apps: { contacts: "People and address books" } }, "People and address books"],
    ["search_tools", { query: ["invoice", "attachment"] }, { tools: [] }, "invoice or attachment"],
    ["current_view", {}, { app: "mail", open: [{ type: "mail.conversation", id: "hidden-reference" }] }, "One linked item"],
    [
      "current_view",
      {},
      {
        app: "grids",
        open: [
          { type: "grids.base-record", id: "hidden-reference" },
          { type: "grids.base-table", id: "hidden-parent" },
        ],
      },
      "2 linked items",
    ],
    ["current_view", {}, null, "Page context unavailable"],
    [
      "load_tools",
      { names: ["mail.conversation.activity.list"] },
      {
        loaded: [{ name: "mail.conversation.activity.list", call: "mail__query__conversation_dot_activity_dot_list" }],
        alreadyLoaded: [],
        unavailable: [],
        evicted: [],
        titles: { "mail.conversation.activity.list": "List mail activity" },
      },
      "List mail activity",
    ],
    [
      "search_project",
      { query: "invoice" },
      { items: [{ kind: "knowledge", id: "abc123", title: "Invoice policy" }], truncated: false },
      "Invoice policy",
    ],
    [
      "read_project_knowledge",
      { id: "abc123" },
      { title: "Invoice policy", content: "Policy text" },
      "Read Project knowledge: Invoice policy",
    ],
    [
      "list_files",
      { path: "/" },
      { files: [{ path: "/report.pdf", size: 2048, mediaType: "application/pdf", origin: "assistant" }], truncated: false },
      "report.pdf",
    ],
    [
      "read_file",
      { path: "/notes.md", offset: 0, length: 100 },
      {
        path: "/notes.md",
        mediaType: "text/markdown",
        representation: "text",
        content: "hidden",
        offset: 0,
        nextOffset: 42,
        eof: true,
        truncated: false,
      },
      "Bytes 0–42 · complete",
    ],
    [
      "write_file",
      { path: "/notes.md", content: "hidden" },
      { path: "/notes.md", size: 42, mediaType: "text/markdown" },
      "Wrote file: notes.md",
    ],
    ["calculate", { kind: "math", expression: "21 * 2" }, { result: "42" }, "21 * 2"],
    [
      "view_image",
      { path: "/chart.png" },
      { path: "/chart.png", mediaType: "image/png", description: "A rising line chart." },
      "A rising line chart.",
    ],
    [
      "markdown_to_pdf",
      { path: "/report.md" },
      { sourcePath: "/report.md", path: "/report.pdf", size: 4096, mediaType: "application/pdf" },
      "Created PDF: report.pdf",
    ],
    [
      "html_to_pdf",
      { path: "/letter.html", assets: ["/logo.png"] },
      { sourcePath: "/letter.html", path: "/letter.pdf", size: 8192, mediaType: "application/pdf" },
      "Created PDF: letter.pdf",
    ],
    [
      "read_cloud_resource",
      { type: "contacts.contact", id: "abc123" },
      { data: { id: "abc123" }, summary: "Loaded contact Ada" },
      "Loaded contact Ada",
    ],
  ] as const)("renders %s with its readable built-in presentation", (name, args, result, expected) => {
    const completed: AiTurnBlock = {
      id: `${name}-call`,
      kind: "tool",
      callId: `${name}-1`,
      name,
      args,
      status: "completed",
      result,
    };

    const html = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));

    expect(html).toContain(expected);
    expect(html).not.toContain(">Input</p>");
    expect(html).not.toContain(">Response</p>");
    expect(html).not.toContain("k2b-content-structured-data");
    expect(hasOpenDetails(html)).toBe(name === "view_image");
    if (name === "current_view") {
      expect(html).toContain("Get page context");
      expect(html).not.toContain("hidden-reference");
      expect(html).not.toContain("hidden-parent");
    }
    if (name === "load_tools") expect(html).not.toContain("mail.conversation.activity.list");
  });

  test("says why load_tools could not load a tool, in the inherited locale", () => {
    const completed: AiTurnBlock = {
      id: "load-call",
      kind: "tool",
      callId: "load-1",
      name: "load_tools",
      args: { names: ["code_run", "code_open", "spaces.create", "mail.old", "made_up", "assistant-data-analysis"] },
      status: "completed",
      result: {
        loaded: [{ name: "code_run", call: "code_run" }],
        alreadyLoaded: [],
        unavailable: [
          { name: "assistant-data-analysis", reason: "skill" },
          { name: "code_open", reason: "not_offered_in_turn" },
          { name: "spaces.create", reason: "not_allowed" },
          { name: "mail.old", reason: "app_offline" },
          { name: "made_up", reason: "unknown" },
        ],
        evicted: [],
        titles: { code_run: "Code Run" },
      },
    };

    const html = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" });
        },
      }),
    );

    const english = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "en",
        get children() {
          return createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" });
        },
      }),
    );
    expect(english).toContain("A skill, not a tool");

    expect(html).toContain("1 geladen");
    for (const label of ["Ein Skill, kein Werkzeug", "Hier nicht verfügbar", "Nicht erlaubt", "App nicht erreichbar", "Nicht gefunden"]) {
      expect(html).toContain(label);
    }
  });

  test("still lists tools a load_tools result from before #528 did not find", () => {
    const completed: AiTurnBlock = {
      id: "load-call",
      kind: "tool",
      callId: "load-1",
      name: "load_tools",
      args: { names: ["contacts.list", "code_run"] },
      status: "completed",
      result: {
        loaded: ["contacts.list"],
        alreadyLoaded: [],
        missing: ["code_run"],
        evicted: [],
        titles: { "contacts.list": "List contacts" },
      },
    };

    const html = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));

    expect(html).toContain("1 loaded");
    expect(html).toContain("List contacts");
    expect(html).toContain("code_run");
    expect(html).toContain("Not found");
  });

  test("labels a created PDF in the inherited locale", () => {
    const completed: AiTurnBlock = {
      id: "html-pdf-call",
      kind: "tool",
      callId: "html-pdf-1",
      name: "html_to_pdf",
      args: { path: "/letter.html" },
      status: "completed",
      result: { sourcePath: "/letter.html", path: "/letter.pdf", size: 2048, mediaType: "application/pdf" },
    };

    const html = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" });
        },
      }),
    );

    expect(html).toContain("PDF erstellt: letter.pdf");
  });

  test("renders persisted local Bash calls without execution controls", () => {
    const completed: AiTurnBlock = {
      id: "bash-call-1",
      kind: "tool",
      callId: "bash-1",
      name: "local_bash",
      args: { command: "git status --short" },
      status: "completed",
      result: { status: "completed", exitCode: 0, stdout: "", stderr: "", truncated: false },
      isError: false,
    };
    const pending: AiTurnBlock = { ...completed, status: "awaiting_client", result: undefined };

    const completedHtml = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));
    const pendingHtml = renderToString(() => createComponent(AiTurnBlockView, { block: pending, turnId: "turn-1" }));

    expect(completedHtml).toContain("Local Bash");
    expect(completedHtml).toContain("ti-terminal-2");
    expect(completedHtml).toContain("git status --short");
    expect(completedHtml).not.toContain("<small>");
    expect(hasOpenDetails(completedHtml)).toBe(false);
    expect(pendingHtml).toContain("Local Bash");
    expect(pendingHtml).toContain("ti-terminal-2");
    expect(pendingHtml).not.toContain("Approve");
    expect(pendingHtml).not.toContain("Run");
  });

  test("uses semantic built-in icons while a tool runs and after it completes", () => {
    const running: AiTurnBlock = {
      id: "project-call-1",
      kind: "tool",
      callId: "project-1",
      name: "search_project",
      args: { action: "list" },
      status: "running",
    };
    const completed: AiTurnBlock = { ...running, status: "completed", result: { ok: true, message: "Found 1 Project item." } };

    const runningHtml = renderToString(() => createComponent(AiTurnBlockView, { block: running, turnId: "turn-1" }));
    const completedHtml = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));

    expect(runningHtml).toContain("ti-folder-search");
    expect(completedHtml).toContain("ti-folder-search");
  });

  test("keeps Present busy until a completed result is available", () => {
    const running: AiTurnBlock = {
      id: "present-call",
      kind: "tool",
      callId: "present-1",
      name: "present",
      args: { path: "/report.pdf", title: "Quarterly report" },
      status: "running",
    };

    const html = renderToString(() => createComponent(AiTurnBlockView, { block: running, turnId: "turn-1" }));

    expect(html).toContain("Preparing file");
    expect(html).toContain('data-busy="true"');
    expect(html).not.toContain("Quarterly report");
    expect(html).not.toContain("Download");
  });

  test("shows one presented-file label and underlines only the Download text on hover", () => {
    const completed: AiTurnBlock = {
      id: "present-call",
      kind: "tool",
      callId: "present-1",
      name: "present",
      args: { path: "/testdatei.md", title: "Testdatei.md" },
      status: "completed",
      result: { path: "/testdatei.md", size: 120, mediaType: "text/markdown" },
    };

    const html = renderToString(() =>
      createComponent(AiChatActionsProvider, {
        actions: { onOpenFile: () => undefined, fileUrl: () => "/download/testdatei.md" },
        get children() {
          return createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" });
        },
      }),
    );

    expect(html.match(/Testdatei\.md/g)).toHaveLength(1);
    expect(html).toContain('download="testdatei.md"');
    expect(html).toContain('<span class="underline-offset-2 group-hover:underline">Download</span>');
    expect(html).not.toMatch(/<a[^>]*hover:underline/);
  });

  test("a card is one stat tile; its tone colors nothing and its trend stays neutral", () => {
    const block: AiTurnBlock = {
      id: "card",
      kind: "tool",
      callId: "card-1",
      name: "card",
      args: { title: "Uptime", value: "99.98 %", caption: "Last 30 days", tone: "red", trendValue: "+0.4 %", trendDirection: "up" },
      status: "completed",
      result: { displayed: true },
    };
    const html = renderToString(() => createComponent(AiTurnBlockView, { block, turnId: "turn-1" }));
    expect(html).toContain("k2b-stat-cell");
    expect(html).toContain("99.98 %");
    expect(html).toContain("Last 30 days");
    expect(html).toMatch(/k2b-stat-cell__accent"[^>]*data-tone="zinc"/);
    expect(html).toContain("ti-trending-up");
    expect(html).not.toMatch(/bg-red-|border-red-/);
    // A card stands alone, so its text wraps instead of hiding behind an ellipsis.
    expect(html).toMatch(/class="k2b-stat-cell"[^>]*data-wrap="true"/);
  });

  test("folds intermediate text and tools into one work line while results and the final text stay visible", () => {
    const blocks: AiTurnBlock[] = [
      { id: "text-before", kind: "text", text: "Before tool." },
      {
        id: "tool-middle",
        kind: "tool",
        callId: "tool-1",
        name: "unknown_tool",
        status: "completed",
        result: { ok: true },
      },
      {
        id: "card-middle",
        kind: "tool",
        callId: "card-1",
        name: "card",
        args: { title: "Useful card", value: "42" },
        status: "completed",
        result: { ok: true },
      },
      {
        id: "present-middle",
        kind: "tool",
        callId: "present-1",
        name: "present",
        args: { path: "/report.pdf", title: "Useful report" },
        status: "completed",
        result: { path: "/report.pdf", size: 12, mediaType: "application/pdf" },
      },
      { id: "text-after", kind: "text", text: "After tool." },
    ];
    const storedHtml = renderSegment(blocks, { workedMs: 190_000 });
    const liveHtml = renderSegment(blocks, { phase: "running" });

    // Presenting a file stores nothing new, so there is no confirmed outcome to name: the sentence says the turn worked,
    // and its steps and time stand right in their own column (Feinschliff 4).
    expect(storedHtml).toMatch(/ai-turn-work__sentence[^>]*>(?:<!--[^>]*-->)*Worked</);
    expect(storedHtml).toMatch(/ai-turn-work__count[^>]*>(?:<!--[^>]*-->)*3 steps/);
    expect(storedHtml).toMatch(/k2b-chat-activity__duration[^>]*>(?:<!--[^>]*-->)*3 min/);
    expect(storedHtml).toContain('aria-label="Worked 3 minutes, 3 steps"');
    expect(hasOpenDetails(storedHtml)).toBe(false);
    for (const html of [storedHtml, liveHtml]) {
      expect(html).not.toContain("Before tool");
      expect(html).not.toContain("Unknown tool");
      expect(html.indexOf("Useful card")).toBeLessThan(html.indexOf("Useful report"));
      expect(html.indexOf("Useful report")).toBeLessThan(html.indexOf("After tool"));
    }
    expect(liveHtml).not.toContain("Worked");

    const disclosureState = createAiToolDisclosureState();
    disclosureState.set("work:ai-turn:turn-1:0", true);
    const expanded = renderSegment(blocks, { disclosureState });
    expect(expanded.indexOf("Before tool")).toBeLessThan(expanded.indexOf("Useful card"));
    // Steps show directly one level below the work line, never inside a second summary.
    for (const step of ["Unknown tool", "Card", "Deliver file"]) expect(expanded).toContain(step);
    expect(expanded).not.toContain("ti-stack-2");
  });

  test("does not leave empty places in the chat layout", () => {
    const html = renderSegment([]);

    expect(html).not.toContain("<details");
    expect(html).not.toContain("assistant-markdown-block");
  });

  test("keeps failed steps folded and quiet, and preserves an explicit disclosure choice", () => {
    const blocks: AiTurnBlock[] = [
      {
        id: "failed-tool",
        kind: "tool",
        callId: "failed-1",
        name: "unknown_tool",
        status: "failed",
        result: { code: "VALIDATION_FAILED", message: "Mailbox is required" },
        isError: true,
      },
      { id: "final-text", kind: "text", text: "I could not finish that." },
    ];

    const folded = renderSegment(blocks, { workedMs: 2_000 });
    expect(hasOpenDetails(folded)).toBe(false);
    // The failure belongs to the individual step.
    expect(folded).not.toContain("1 failed");
    expect(folded).not.toContain('class="k2b-chat-activity ai-work-step" data-tone="danger"');
    expect(folded).not.toContain("Mailbox is required");
    expect(folded).toContain("I could not finish that.");

    const disclosureState = createAiToolDisclosureState();
    disclosureState.set("work:ai-turn:turn-1:0", true);
    disclosureState.set("failed-tool", true);
    const expanded = renderSegment(blocks, { disclosureState });
    // Without an actionable detail the failed step needs only its outcome.
    expect(expanded).toContain("Unknown tool");
    expect(expanded).toMatch(/class="k2b-chat-activity__meta k2b-truncate-fade" data-tone="danger"[^>]*>Failed</);
    expect(expanded).not.toContain('aria-label="Details: Unknown tool"');
    expect(expanded).not.toContain("Mailbox is required");
    expect(expanded).not.toContain("VALIDATION_FAILED");
  });

  test("a code run or inspection that reported an error is a failed step like any other, with no special case", () => {
    const step = (name: string, status: "error" | "completed"): AiTurnBlock => ({
      id: `tool-${name}-${status}`,
      kind: "tool",
      callId: `${name}-${status}`,
      name,
      args: { title: "report.ts" },
      status: "completed",
      result: { status, output: "" },
    });
    const disclosureState = createAiToolDisclosureState();
    disclosureState.set("work:ai-turn:turn-1:0", true);
    const html = renderSegment(
      [step("code_run", "error"), step("code_inspect", "error"), step("code_run", "completed"), { id: "t", kind: "text", text: "Done." }],
      { disclosureState },
    );
    const rows = html
      .split("<details")
      .slice(2)
      .map((part) => part.slice(0, part.indexOf("</summary>")));
    expect(rows.map((part) => part.includes('data-tone="danger"'))).toEqual([true, true, false]);
    expect(rows.slice(0, 2).every((part) => part.includes("ti-alert-circle") && !/\sopen(?:=""|(?=[\s>]))/.test(part))).toBe(true);
  });

  test("shows categorized fetch_file failures as a clear danger activity", () => {
    const failed: AiTurnBlock = {
      id: "fetch-file-failed",
      kind: "tool",
      callId: "fetch-call-1",
      name: "fetch_file",
      args: { url: "https://files.example/missing.pdf" },
      status: "failed",
      result: "File not found — The linked file does not exist or is no longer available.",
      isError: true,
    };

    const html = renderToString(() => createComponent(AiTurnBlockView, { block: failed, turnId: "turn-fetch" }));

    expect(html).toContain('data-tone="danger"');
    expect(html).toContain("File not found");
    expect(html).toContain("The linked file does not exist or is no longer available.");
    expect(html).not.toContain("Fetch file failed");
    expect(hasOpenDetailsContaining(html, "File not found")).toBe(true);
    expect(html).toContain("https://files.example/missing.pdf");
  });

  test("shows fetched file identity, metadata, and destination with a first-party favicon", () => {
    const completed: AiTurnBlock = {
      id: "fetch-file-completed",
      kind: "tool",
      callId: "fetch-call-2",
      name: "fetch_file",
      args: { url: "https://github.com/example/repo/raw/main/guide.pdf" },
      status: "completed",
      result: {
        path: "/imports/guide.pdf",
        size: 2048,
        mediaType: "application/pdf",
        url: "https://raw.githubusercontent.com/example/repo/main/guide.pdf",
      },
      isError: false,
    };

    const html = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-fetch" }));

    expect(html).toContain("Fetched guide.pdf");
    expect(html).toContain("github.com · 2.0 KB · application/pdf");
    expect(html).toContain('src="https://github.com/favicon.ico"');
    expect(html).toContain("https://raw.githubusercontent.com/example/repo/main/guide.pdf");
    expect(html).toContain("/imports/guide.pdf");
    expect(html).not.toContain("Readable copy");
    expect(html).not.toContain(">Input</p>");
    expect(html).not.toContain(">Response</p>");
  });

  test("shows the readable copy of a fetched web page next to the raw file, in the inherited locale", () => {
    const completed: AiTurnBlock = {
      id: "fetch-page-completed",
      kind: "tool",
      callId: "fetch-call-3",
      name: "fetch_file",
      args: { url: "https://news.example/story.html" },
      status: "completed",
      result: {
        path: "/imports/story.html",
        size: 4096,
        mediaType: "text/html",
        url: "https://news.example/story.html",
        readable: { path: "/imports/story.md", size: 900, note: "Read this path first." },
      },
      isError: false,
    };
    const render = (locale: string) =>
      renderToString(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(AiTurnBlockView, { block: completed, turnId: "turn-fetch" });
          },
        }),
      );

    const english = render("en");
    expect(english).toContain("Fetched story.html");
    expect(english).toContain(">Saved as</dt>");
    expect(english).toContain(">Readable copy</dt>");
    expect(english).toContain("/imports/story.md");

    const german = render("de");
    expect(german).toContain("Heruntergeladen: story.html");
    expect(german).toContain(">Quelle</dt>");
    expect(german).toContain(">Gespeichert als</dt>");
    expect(german).toContain(">Lesbare Kopie</dt>");
  });

  test("the server draws an inline decision, defers large content and keeps the reviewed message after a send", async () => {
    const { actionFixtures } = await import("./action-question.fixtures");
    const fixtures = actionFixtures("en");
    const render = (block: AiTurnBlock) =>
      renderToString(() =>
        createComponent(AiChatActionsProvider, {
          actions: { onApproval: async () => undefined },
          get children() {
            return createComponent(AiTurnBlockView, { block, turnId: "turn-1" });
          },
        }),
      );
    const removal = render(fixtures.del!.block);
    expect(removal).toContain("data-chat-approval");
    expect(removal).toContain("Retro");
    expect(removal).toContain('data-variant="danger"');
    const large = render(fixtures.large!.block);
    expect(large).toContain("Read the complete proposal before approving.");
    expect(large).toMatch(/<button(?=[^>]*data-approval-primary)(?=[^>]*disabled)/);
    expect(large).not.toContain("chat-proposal__field");
    const done = render({ ...fixtures.mail!.block, status: "completed", approved: true, approval: undefined });
    expect(done).toContain("We plan the details on Monday at 9");
    expect(done).not.toContain('data-state="open"');
    expect(done).not.toContain("data-approval-edit");
  });

  test("keeps the app identity on approval prompts", () => {
    const renderApproval = (approvalBlock: AiTurnBlock) =>
      renderToString(() =>
        createComponent(AiChatActionsProvider, {
          actions: { onApproval: async () => undefined },
          get children() {
            return createComponent(AiTurnBlockView, { block: approvalBlock, turnId: "turn-1" });
          },
        }),
      );
    // The v10 frame names the app accessibly; the full input is deferred to the shared detail dialog.
    const html = renderApproval(block("awaiting_approval"));
    expect(html).toContain('aria-label="Approval · Contacts"');
    expect(html).toContain('data-approval-frame=""');
    expect(html).toContain("List contacts?");
    expect(html).toContain("I'm asking because Contacts always asks for this.");
    expect(html).toContain('data-variant="ai"');
    expect(html).toContain("List contacts");
    expect(html).toContain("Don't run");
    expect(html).not.toContain("Contacts: List contacts");
    expect(html).not.toContain("Review the validated arguments");
    expect(html).not.toContain("ai-approval");
    expect(html).not.toContain("k2b-split-button");
    expect(html).not.toContain("Always approve");
    // A question with nothing else to show shows the call's input in its details, as plain text.
    expect(html).not.toContain("cloud-action-details");
    expect(renderApprovalDetails(block("awaiting_approval"))).toContain('<p class="cloud-blocks__text">{\n  "limit": 10\n}</p>');

    const rememberable = block("awaiting_approval");
    if (rememberable.kind !== "tool" || !rememberable.approval) throw new Error("approval block missing");
    rememberable.approval.allowAlways = true;
    expect(renderApproval(rememberable)).not.toContain("Always approve");

    const customReview = block("awaiting_approval");
    if (customReview.kind !== "tool" || !customReview.approval) throw new Error("approval block missing");
    customReview.approval.review = {
      message: "The draft includes an external recipient.",
      details: [
        { label: "Access", value: "**Read calendar**\n\nSpaces · Read only", display: "block", format: "markdown" },
        { label: "Subject", value: "Release follow-up" },
        { label: "Recipients", value: "Ada", display: "inline" },
        { label: "Send on", value: "2026-08-20", format: "date" },
        { label: "Send at", value: "2026-08-20T09:00:00+02:00", format: "date-time" },
        { label: "Proposed body", value: "Hello **Ada**\n<script>alert('plain text')</script>", display: "block" },
      ],
      links: [
        { rel: "open", href: "/app/contacts" },
        { rel: "edit", href: "/app/mail/MbA123/drafts/DrG789", title: "Edit draft" },
      ],
      approvalScope: "book:default",
    };
    const compactHtml = renderApproval(customReview);
    const customHtml = renderApprovalDetails(customReview);
    expect(compactHtml).toContain("The draft includes an external recipient.");
    expect(compactHtml).toContain("See everything");
    expect(compactHtml).not.toContain("Release follow-up");
    // The old message is the question as it is; its details read as its lines did, as plain text, and times read in
    // the reader's zone instead of as ISO text.
    expect(customHtml).toContain("Subject: Release follow-up\nRecipients: Ada\nSend on: Aug 20, 2026\nSend at: Aug 20, 2026, 07:00");
    expect(customHtml).toContain("Proposed body: Hello **Ada**");
    expect(customHtml).toContain("&lt;script>alert('plain text')&lt;/script>");
    expect(customHtml).toContain("Spaces · Read only");
    expect(customHtml).not.toContain("<strong>Read calendar</strong>");
    expect(customHtml).not.toContain("<strong>Ada</strong>");
    expect(customHtml).not.toContain("<script>");
    // Read it all opens the thing the review links, and every other link of the review stays before the answer.
    expect(customHtml).toContain('href="/app/contacts"');
    expect(customHtml).toContain('href="/app/mail/MbA123/drafts/DrG789"');
    expect(customHtml).toContain(">Edit draft</a>");
    expect(customHtml).not.toContain("data-approval-primary");
    expect(customHtml).not.toMatch(/border-[ty]\b/);
    expect(customHtml).not.toContain("book:default");
  });
  test("shows capability rows and approval cards in the reader's language", () => {
    const german = (status: Parameters<typeof block>[0]) => {
      const value = block(status);
      if (value.kind !== "tool" || !value.presentation) throw new Error("tool block missing");
      value.name = "mail__action__draft_dot_create";
      value.presentation = {
        ...value.presentation,
        appId: "mail",
        appName: "E-Mail",
        title: "Mail-Entwurf erstellen",
        capabilityKind: "action",
      };
      if (value.approval) value.approval = { message: "E-Mail: Mail-Entwurf erstellen", allowAlways: true };
      return value;
    };
    const render = (value: AiTurnBlock, locale: string) =>
      renderToString(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(AiChatActionsProvider, {
              actions: { onApproval: async () => undefined },
              get children() {
                return createComponent(AiTurnBlockView, { block: value, turnId: "turn-1" });
              },
            });
          },
        }),
      );

    const approval = render(german("awaiting_approval"), "de");
    expect(approval).toContain("Mail-Entwurf erstellen?");
    expect(approval).toContain("Ich frage, weil E-Mail hier jedes Mal fragt.");
    expect(approval).toContain("Nicht ausführen");
    expect(approval).toContain("Mail-Entwurf erstellen");
    expect(approval).not.toContain("Immer freigeben");
    expect(approval).not.toContain("E-Mail: Mail-Entwurf erstellen");
    expect(approval).not.toMatch(/(Action|Reject|Always approve|Don't run)<\/span>/);

    const reviewed = german("awaiting_approval");
    if (reviewed.kind !== "tool" || !reviewed.approval) throw new Error("approval block missing");
    reviewed.approval.review = {
      message: "Entwurf im Postfach Vertrieb speichern.",
      details: [{ label: "Betreff", value: "Angebot" }],
      links: [{ rel: "edit", href: "/app/mail/MbA123/drafts/DrG789" }],
      approvalScope: "mailbox:1",
    };
    const reviewedHtml = render(reviewed, "de");
    expect(reviewedHtml).toContain("Entwurf im Postfach Vertrieb speichern.");
    expect(reviewedHtml).not.toContain("Betreff: Angebot");
    expect(renderApprovalDetails(reviewed, "de")).toContain("Betreff: Angebot");

    // An app Action's outcome is one line in the same place: running, done, failed, rejected.
    const running = render(german("running"), "de");
    expect(running).toContain("Wird ausgeführt: Mail-Entwurf erstellen");
    const done = german("completed");
    if (done.kind !== "tool") throw new Error("tool block missing");
    expect(render(done, "de")).toContain("Erledigt: Mail-Entwurf erstellen");
    const failed = german("failed");
    if (failed.kind !== "tool") throw new Error("tool block missing");
    failed.result = {};
    const failedHtml = render(failed, "de");
    // A failure without an app's code proves nothing about the effect: it reads as failed, never as not run.
    expect(failedHtml).toContain("Fehlgeschlagen: Mail-Entwurf erstellen");
    expect(failedHtml).not.toContain("Nicht ausgeführt");
    expect(failedHtml).toContain("Die Aktion konnte nicht abgeschlossen werden.");
    expect(failedHtml).toContain('data-tone="error"');

    const rejected = german("awaiting_approval");
    if (rejected.kind !== "tool") throw new Error("tool block missing");
    rejected.status = "rejected";
    rejected.approval = undefined;
    const rejectedHtml = render(rejected, "de");
    expect(rejectedHtml).toContain("Abgelehnt: Mail-Entwurf erstellen");
    expect(rejectedHtml).toContain("Hier abgelehnt.");

    // English readers keep the English chrome around whatever title the server presented.
    const english = render(block("awaiting_approval"), "en");
    expect(english).toContain("List contacts?");
    expect(english).toContain("Don't run");
    expect(english).not.toContain("Nicht ausführen");
  });
  test("defers remembering to the detail dialog, never offers Always, and keeps the full website request in its details", () => {
    const render = (approval: NonNullable<Extract<AiTurnBlock, { kind: "tool" }>["approval"]>, locale = "en") =>
      renderToString(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(AiChatActionsProvider, {
              actions: { onApproval: async () => undefined },
              get children() {
                return createComponent(AiTurnBlockView, {
                  turnId: "turn-1",
                  block: {
                    id: "run",
                    kind: "tool",
                    callId: "run-approval-0",
                    name: "code_run",
                    args: {},
                    status: "awaiting_approval",
                    approval,
                  },
                });
              },
            });
          },
        }),
      );
    const action = render({ message: "Spaces: Create task", allowAlways: true, allowChat: true });
    expect(action).not.toContain("Don't ask again in this chat");
    expect(action).toContain("See everything");
    expect(action).not.toContain("Always approve");
    const websiteApproval = {
      message: "HTTP request: GET https://query1.finance.yahoo.com/v7/finance/quote?symbols=NVDA",
      allowAlways: false,
      allowChat: true,
      website: "https://query1.finance.yahoo.com",
    };
    const website = render(websiteApproval);
    expect(website).not.toContain("Allow this website in this chat");
    expect(website).toContain("See everything");
    expect(
      renderApprovalDetails({
        id: "run",
        kind: "tool",
        callId: "run-approval-0",
        name: "code_run",
        args: {},
        status: "awaiting_approval",
        approval: websiteApproval,
      }),
    ).toContain("https://query1.finance.yahoo.com/v7/finance/quote?symbols=NVDA");
    expect(website).not.toContain("Always approve");
    expect(website).not.toContain("ask again in this chat");
    expect(render({ message: "POST", allowAlways: false, allowChat: false })).not.toContain("k2b-chat-decision__remember");
    const german = render({ message: "GET", allowAlways: false, allowChat: true, website: "https://example.com" }, "de");
    expect(german).not.toContain("Diese Website in diesem Chat erlauben");
    expect(german).toContain("Alles ansehen");
    expect(render({ message: "Spaces", allowAlways: true, allowChat: true }, "de")).not.toContain("In diesem Chat nicht mehr fragen");
  });
  test("shows every request a website approval let through with its full URL and a revoke action", () => {
    const run: AiTurnBlock = {
      id: "run-receipts",
      kind: "tool",
      callId: "run",
      name: "code_run",
      args: {},
      status: "completed",
      result: { status: "ok" },
      receipts: [
        { method: "GET", url: "https://query1.finance.yahoo.com/v8/finance/chart/NVDA?range=1d&interval=5m" },
        { method: "HEAD", url: "https://query1.finance.yahoo.com/" },
      ],
    };
    const render = (actions: Parameters<typeof AiChatActionsProvider>[0]["actions"], locale = "en") =>
      renderToString(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(AiChatActionsProvider, {
              actions,
              get children() {
                return createComponent(AiTurnBlockView, { block: run, turnId: "turn-1" });
              },
            });
          },
        }),
      );
    const html = render({ onRevokeWebsite: async () => undefined });
    expect(html).toContain("query1.finance.yahoo.com");
    expect(html).toContain("Allowed for this chat · 2 requests without asking");
    expect(html).toContain("https://query1.finance.yahoo.com/v8/finance/chart/NVDA?range=1d&amp;interval=5m");
    expect(html).toContain('aria-label="Revoke the approval for query1.finance.yahoo.com"');
    expect(render({})).not.toContain("Revoke the approval");
    expect(render({ onRevokeWebsite: async () => undefined }, "de")).toContain("Für diesen Chat erlaubt · 2 Abrufe ohne Rückfrage");
    const extract: AiTurnBlock = {
      id: "extract",
      kind: "tool",
      callId: "extract",
      name: "web_extract",
      args: { url: "https://example.com/a?b=1" },
      status: "completed",
      result: { url: "https://example.com/a?b=1", content: "", truncated: false },
      receipts: [{ method: "GET", url: "https://example.com/a?b=1" }],
    };
    expect(renderToString(() => createComponent(AiTurnBlockView, { block: extract, turnId: "turn-1" }))).toContain(
      "Allowed for this chat · 1 request without asking",
    );
    // A run that failed, as after an HTTP 401, still shows each request that went out, with its revoke action.
    const failed: AiTurnBlock = {
      ...run,
      id: "run-failed",
      callId: "run-failed",
      status: "failed",
      isError: true,
      result: "Request failed with HTTP 401.",
    };
    const failedHtml = renderToString(() =>
      createComponent(AiChatActionsProvider, {
        actions: { onRevokeWebsite: async () => undefined },
        get children() {
          return createComponent(AiTurnBlockView, { block: failed, turnId: "turn-1" });
        },
      }),
    );
    expect(failedHtml).toContain("Allowed for this chat · 2 requests without asking");
    expect(failedHtml).toContain("https://query1.finance.yahoo.com/v8/finance/chart/NVDA?range=1d&amp;interval=5m");
    expect(failedHtml).toContain('aria-label="Revoke the approval for query1.finance.yahoo.com"');
  });

  test("renders a rejected approval as one outcome line", () => {
    const rejected = block("awaiting_approval");
    if (rejected.kind !== "tool") throw new Error("tool block missing");
    rejected.status = "rejected";
    rejected.approval = undefined;
    rejected.result = "Capability Action was rejected by the user.";
    rejected.isError = true;

    const html = renderToString(() => createComponent(AiTurnBlockView, { block: rejected, turnId: "turn-1" }));

    expect(html).toContain("Rejected: List contacts");
    expect(html).toContain("You declined.");
    expect(html).toContain('data-approval-frame=""');
    expect(html).toContain('data-state="decided"');
    expect(html).toContain('data-outcome-tone="off"');
    expect(html).not.toContain("Capability Action was rejected by the user.");
    expect(html).not.toContain(">Input</p>");
    expect(html).not.toContain(">Response</p>");
    expect(html).not.toContain("k2b-content-structured-data");
    expect(hasOpenDetails(html)).toBe(false);
  });
});

describe("live tool disclosure stability", () => {
  test("keeps a user disclosure override across a remounted turn", () => {
    const disclosureState = createAiToolDisclosureState();
    const completed: AiTurnBlock = {
      id: "tool-stable",
      kind: "tool",
      callId: "call-stable",
      name: "unknown_tool",
      status: "completed",
      result: { step: 1 },
    };

    const initialHtml = renderSegment([completed], { phase: "running", disclosureState });
    expect(hasOpenDetails(initialHtml)).toBe(false);

    disclosureState.set("work:ai-turn:turn-1:0", true);
    const nextHtml = renderSegment([{ ...completed, result: { step: 2 } }], { disclosureState });
    expect(hasOpenDetails(nextHtml)).toBe(true);
  });

  test("does not recreate stored timeline items for active-turn updates", () => {
    const storedMessage: AiStoredMessage = {
      id: "message-1",
      shortId: "msg1",
      conversationId: "conversation-1",
      seq: 1,
      kind: "message",
      message: { role: "user", content: [{ type: "text", text: "Hello" }] },
      loopId: null,
      modelId: null,
      providerModel: null,
      usage: null,
      stopReason: null,
      loopAggregate: null,
      loopDoneReason: null,
      compactedAt: null,
      meta: null,
      createdAt: "2026-08-20T12:00:00.000Z",
    };
    const activeTurn: AiActiveTurn = {
      turnId: "turn-1",
      attempt: 1,
      seq: 2,
      status: "running",
      blocks: [{ id: "text-1", kind: "text", text: "Working" }],
      modelId: null,
    };

    createRoot((dispose) => {
      const [messages] = createSignal<readonly AiStoredMessage[]>([storedMessage]);
      const [active, setActive] = createSignal<AiActiveTurn | null>(activeTurn);
      let timeline: Accessor<readonly import("@k2b/ui").ChatTimelineItem[]> | undefined;
      createComponent(AiChatActionsProvider, {
        actions: {},
        get children() {
          timeline = createAiChatTimeline({ messages, activeTurn: active });
          return undefined;
        },
      });

      const storedBefore = timeline?.()[0];
      setActive({ ...activeTurn, seq: 3, blocks: [...activeTurn.blocks, { id: "text-2", kind: "text", text: "More" }] });
      expect(timeline?.()[0]).toBe(storedBefore);
      dispose();
    });
  });
});

describe("survey presentation", () => {
  test("is a flat choice like a view's: no hull, flat option cards, the state and one quiet answer below", () => {
    const html = renderToString(() =>
      createComponent(CloudSurveyBlock, {
        args: {
          title: "Choose a follow-up time",
          description: "When should I remind you?",
          questions: [
            {
              id: "timing",
              type: "single",
              label: "Reminder",
              required: true,
              options: [
                { label: "Tomorrow morning", value: "tomorrow" },
                { label: "Friday afternoon", value: "friday" },
              ],
            },
            {
              id: "confidence",
              type: "rating",
              label: "Confidence",
              min: 1,
              max: 5,
            },
          ],
        },
        onSubmit: async () => undefined,
      }),
    );

    expect(html).toContain("Choose a follow-up time");
    // The same parts as a view's Choice block, never a box around boxes.
    expect(html).toContain('class="cloud-blocks__choice');
    expect(html).toContain('class="cloud-blocks__question"');
    expect(html).toContain("k2b-choice-list");
    expect(html).toContain('role="radio"');
    expect(html).toContain('class="k2b-slider"');
    expect(html).not.toContain("rounded-xl border");
    expect(html).not.toContain(">Survey</p>");
    expect(html).toContain("Tomorrow morning");
    expect(html).toContain("Friday afternoon");
    expect(html).not.toMatch(/border-t\b/);
    expect(html).toContain('class="cloud-blocks__choice-foot"');
    expect(html).toMatch(/data-variant="secondary"[^>]*>(?:(?!<\/button>).)*Submit/s);
    expect(html).not.toContain('data-variant="ai"');
  });

  test("speaks the reader's language and labels a text answer with its question", () => {
    const html = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CloudSurveyBlock, {
            args: { title: "Ablage", questions: [{ id: "folder", type: "text", label: "In welchen Ordner?" }] },
            onSubmit: () => {},
          });
        },
      }),
    );
    expect(html).toContain("Absenden");
    // The input is named by its visible question, not by a copy that can drift from it.
    const labelledBy = /<input[^>]*aria-labelledby="([^"]+)"/.exec(html)?.[1];
    expect(labelledBy).toBeTruthy();
    expect(html).toContain(`id="${labelledBy}" class="text-xs font-medium text-primary">In welchen Ordner?`);
    expect(html).not.toMatch(/>Survey<|>Submit</);
  });

  test("names each answer by its own question even when answer keys hold spaces or repeat", () => {
    const html = renderToString(() =>
      createComponent(CloudSurveyBlock, {
        args: CloudAiSurveyInputSchema.parse({
          title: "Kontakt",
          questions: [
            { id: "contact name", type: "text", label: "Name" },
            {
              id: "contact name",
              type: "single",
              label: "Rolle",
              options: [
                { label: "Kunde", value: "customer" },
                { label: "Lieferant", value: "supplier" },
              ],
            },
          ],
        }),
        onSubmit: () => {},
      }),
    );
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    const references = [...html.matchAll(/aria-labelledby="([^"]+)"/g)].map((match) => match[1]!);
    expect(references).toHaveLength(2);
    for (const reference of references) expect(ids).toContain(reference);
    // Without a label from the model, the button speaks the reader's language.
    expect(html).toContain("Submit");
  });

  test("renders accepted survey answers in the shared user bubble", () => {
    const completed: AiTurnBlock = {
      id: "survey-call",
      kind: "tool",
      callId: "call-1",
      name: "survey",
      args: {
        title: "Invoice details",
        questions: [{ id: "amount", type: "text", label: "Amount" }],
      },
      status: "completed",
      frontendMode: "client_interaction",
      result: { submitted: true, answers: { amount: "150 EUR" } },
    };

    const activeHtml = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1", active: true }));
    const historicalHtml = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));

    expect(activeHtml).toContain('data-role="user"');
    expect(activeHtml).toContain("Amount");
    expect(activeHtml).toContain("150 EUR");
    expect(activeHtml).not.toContain("<details");
    expect(activeHtml).not.toContain("Submit</span>");
    expect(historicalHtml).toBe(activeHtml);
  });
});

describe("survey answer timeline", () => {
  const survey = {
    id: "tool:survey-1",
    kind: "tool",
    callId: "survey-1",
    name: "survey",
    status: "completed",
    frontendMode: "client_interaction",
    args: {
      title: "Preferences",
      questions: [
        {
          id: "choice",
          type: "multiple",
          label: "Which days?",
          options: [
            { value: "mo", label: "Monday" },
            { value: "tu", label: "Tuesday" },
          ],
        },
        { id: "note", type: "text", label: "Anything else?" },
      ],
    },
    result: { submitted: true, answers: { choice: ["mo", "tu"], note: "<script>hello</script>\nSecond line" } },
  } satisfies Extract<AiTurnBlock, { kind: "tool" }>;

  const turn = (blocks: AiTurnBlock[]): AiActiveTurn => ({
    turnId: "survey-turn",
    attempt: 1,
    seq: 1,
    status: "running",
    blocks,
    modelId: null,
  });
  const snapshot = (messages: AiStoredMessage[], activeTurn: AiActiveTurn | null) =>
    createRoot((dispose) => {
      const items = createAiChatTimeline({ messages: () => messages, activeTurn: () => activeTurn })();
      const result = items.map((item) => ({
        ...item,
        html: renderToString(() => item.content),
      }));
      dispose();
      return result;
    });
  const stored = (message: AiStoredMessage["message"], seq: number): AiStoredMessage => ({
    id: `stored-${seq}`,
    shortId: `stored-${seq}`,
    conversationId: "conversation-1",
    seq,
    kind: "message",
    message,
    loopId: "survey-turn",
    modelId: null,
    providerModel: null,
    usage: null,
    stopReason: null,
    loopAggregate: null,
    loopDoneReason: null,
    compactedAt: null,
    meta: null,
    createdAt: "2026-09-08T12:00:00Z",
  });

  test("keeps accepted answers between assistant outputs in live and reloaded history", () => {
    const active = snapshot(
      [],
      turn([{ id: "before", kind: "text", text: "Before answer" }, survey, { id: "after", kind: "text", text: "After answer" }]),
    );
    const history = snapshot(
      [
        stored(
          {
            role: "assistant",
            content: [
              { type: "text", text: "Before answer" },
              { type: "tool_call", id: survey.callId, name: survey.name, args: survey.args },
            ],
          },
          1,
        ),
        stored({ role: "tool_result", callId: survey.callId, name: survey.name, result: survey.result }, 2),
        stored({ role: "assistant", content: [{ type: "text", text: "After answer" }], stopReason: "stop" }, 3),
      ],
      null,
    );
    for (const items of [active, history]) {
      expect(items.map((item) => item.kind === "message" && item.role)).toEqual(["assistant", "user", "assistant"]);
      expect(items[0]!.html).toContain("Before answer");
      expect(items[2]!.html).toContain("After answer");
      expect(items[1]!.html).toContain("Which days?");
      expect(items[1]!.html).toContain("Monday, Tuesday");
      expect(items[1]!.html).toContain("&lt;script>hello&lt;/script>");
      expect(items[1]!.html).not.toContain("<details");
      expect(items[0]!.html + items[2]!.html).not.toContain("Which days?");
      expect(items[1]!.kind === "message" && items[1]!.actions).toBeUndefined();
    }
    expect(active[1]!.id).toBe(history[1]!.id);
    expect(history.filter((item) => item.kind === "message" && item.actions?.length)).toHaveLength(1);
  });

  test("replaces only accepted results and keeps assistant progress after the answer", () => {
    for (const pending of [
      { ...survey, status: "awaiting_client" as const, result: undefined },
      { ...survey, status: "failed" as const, isError: true },
      { ...survey, result: { submitted: false } },
    ]) {
      const items = snapshot([], turn([pending]));
      expect(items.map((item) => item.kind === "message" && item.role)).toEqual(["assistant"]);
    }
    const accepted = snapshot([], turn([survey]));
    expect(accepted.map((item) => item.kind === "message" && item.role)).toEqual(["user", "assistant"]);
    expect(accepted[1]).toMatchObject({ status: "streaming" });
    // The running segment after the answer shows its work line from the start: Gustav thinks.
    expect(accepted[1]!.html).toContain('class="k2b-chat-activity ai-turn-work"');
    expect(accepted[1]!.html).toContain(">Thinking<");
  });

  test("keeps empty answers and zero ratings readable and IDs scoped to their turn", () => {
    const result = { submitted: true, answers: { choice: [], score: 0 } };
    const first = snapshot([], turn([{ ...survey, result }]));
    const second = snapshot([], { ...turn([{ ...survey, result }]), turnId: "another-turn" });
    expect(first[0]!.html).toContain("No answer");
    expect(first[0]!.html).toContain(">0</dd>");
    expect(first[0]!.id).not.toBe(second[0]!.id);
  });

  test("preserves consecutive surveys and steering in their original order", () => {
    const items = snapshot(
      [],
      turn([
        survey,
        { id: "steer-1", kind: "steer_message", steerId: "steer-1", text: "One more thing", status: "pending" },
        { ...survey, id: "tool:survey-2", callId: "survey-2", name: "cloud_survey" },
      ]),
    );
    expect(items.map((item) => item.kind === "message" && item.role)).toEqual(["user", "user", "user", "assistant"]);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    expect(items[1]!.html).toContain("One more thing");
  });
});

describe("text editor presentation", () => {
  test.each(["plain", "markdown"] as const)("renders %s source in the direct Markdown editor", (format) => {
    const html = renderToString(() =>
      createComponent(CloudTextEditorBlock, {
        args: {
          title: "Review mail",
          description: "Adjust this draft before I continue.",
          content: "Hello **Ada**",
          format,
          submitLabel: "Use draft",
        },
        onSubmit: async () => undefined,
      }),
    );

    expect(html).toContain("Review mail");
    expect(html).toContain('aria-label="Review mail"');
    expect(html).toContain("k2b-markdown-editor");
    expect(html).not.toContain("k2b-autocomplete");
    expect(html).not.toContain('data-fill="true"');
    expect(html).not.toContain("Adjust this draft before I continue.");
    expect(html).toContain("Suggest changes");
    expect(html).toContain("13 / 20,000");
    expect(html).toContain("Use draft");
    expect(html).toContain("20,000");
  });

  test("speaks the reader's language in the editor and in its receipt", () => {
    const inGerman = (render: () => JSX.Element) =>
      renderToString(() =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return render();
          },
        }),
      );
    const editor = inGerman(() =>
      createComponent(CloudTextEditorBlock, {
        // Parsed like a real call, so a schema default cannot put English back.
        args: CloudAiTextEditorInputSchema.parse({ title: "Antwort", content: "Hallo" }),
        onSubmit: async () => undefined,
      }),
    );
    expect(editor).toContain('aria-label="Antwort"');
    expect(editor).toContain("Änderungen vorschlagen");
    expect(editor).toContain("Weiter");
    expect(editor).not.toMatch(/Suggest changes|Review text|>Continue</);
    const receipt = inGerman(() =>
      createComponent(AiTurnBlockView, {
        block: {
          id: "text-editor-call",
          kind: "tool",
          callId: "call-3",
          name: "text_editor",
          args: { content: "Hallo" },
          status: "completed",
          frontendMode: "client_interaction",
          result: { submitted: false, feedback: "Kürzer, bitte." },
        },
        turnId: "turn-1",
      }),
    );
    expect(receipt).toContain("Texteditor");
    expect(receipt).toContain("Text prüfen · Änderungen gewünscht");
    expect(receipt).toContain("Rückmeldung");
    expect(receipt).not.toMatch(/text editor|changes requested|Feedback</);
  });

  test("collapses accepted text immediately and keeps the exact source in details", () => {
    const completed: AiTurnBlock = {
      id: "text-editor-call",
      kind: "tool",
      callId: "call-2",
      name: "text_editor",
      args: { title: "Review mail", content: "Initial", format: "markdown" },
      status: "completed",
      frontendMode: "client_interaction",
      result: { submitted: true, content: "Hello **Ada**", format: "markdown" },
    };
    const activeHtml = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1", active: true }));
    const historicalHtml = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));

    expect(activeHtml).toContain("Review mail · waiting");
    expect(activeHtml).toContain('class="group w-full min-w-0 text-xs"');
    expect(activeHtml).toContain('class="mt-1 w-full min-w-0 rounded-md not-dark:bg-zinc-100/70');
    expect(activeHtml).toContain("Hello **Ada**");
    expect(activeHtml).not.toContain("<strong>Ada</strong>");
    expect(activeHtml).not.toContain("Waiting for Gustav to continue");
    expect(historicalHtml).toContain("Review mail · submitted");
  });

  test("keeps revision feedback distinct from accepted source", () => {
    const completed: AiTurnBlock = {
      id: "text-editor-feedback-call",
      kind: "tool",
      callId: "call-3",
      name: "text_editor",
      args: { title: "Review mail", content: "Initial", format: "markdown" },
      status: "completed",
      frontendMode: "client_interaction",
      result: { submitted: false, feedback: "Make the opening more direct." },
    };

    const activeHtml = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1", active: true }));
    const historicalHtml = renderToString(() => createComponent(AiTurnBlockView, { block: completed, turnId: "turn-1" }));

    expect(activeHtml).toContain("Review mail · revising");
    expect(activeHtml).toContain("Make the opening more direct.");
    expect(activeHtml).toContain("Feedback");
    expect(historicalHtml).toContain("Review mail · changes requested");
    expect(historicalHtml).not.toContain("Initial");
  });
});

describe("scheduled result presentation", () => {
  test("keeps natural result prose and shows its originating background run", () => {
    const entry: AiStoredMessage = {
      id: "background-result",
      shortId: "bgresult",
      conversationId: "chat",
      seq: 1,
      kind: "message",
      message: { role: "assistant", content: [{ type: "text", text: "The morning overview is ready." }] },
      loopId: null,
      modelId: null,
      providerModel: null,
      usage: null,
      stopReason: null,
      loopAggregate: null,
      loopDoneReason: null,
      compactedAt: null,
      meta: { scheduledTask: { taskId: "task", occurrenceId: "run", scheduledFor: "2026-09-20T08:00:00Z", trigger: "scheduled" } },
      createdAt: "2026-09-20T08:01:00Z",
    };
    const html = renderToString(() =>
      createComponent(AiChatActionsProvider, {
        actions: {},
        get children() {
          const items = createAiChatTimeline({ messages: () => [entry], activeTurn: () => null })();
          return items.map((item) => item.content);
        },
      }),
    );
    expect(html).toContain("The morning overview is ready.");
    expect(html).toContain("Background run");
    expect(html).not.toContain("<button");
    expect(html).toContain("ti-calendar-time");
    expect(html).not.toContain("Scheduled task task");
  });

  const routineLine = (text: string, scheduledTask: NonNullable<NonNullable<AiStoredMessage["meta"]>["scheduledTask"]>, locale: string) => {
    const entry: AiStoredMessage = {
      id: "routine-line",
      shortId: "rtline",
      conversationId: "chat",
      seq: 1,
      kind: "message",
      message: { role: "assistant", content: [{ type: "text", text }] },
      loopId: null,
      modelId: null,
      providerModel: null,
      usage: null,
      stopReason: null,
      loopAggregate: null,
      loopDoneReason: null,
      compactedAt: null,
      meta: { scheduledTask },
      createdAt: "2026-10-16T14:31:00Z",
    };
    return renderToString(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return createComponent(AiChatActionsProvider, {
            actions: {},
            get children() {
              return createAiChatTimeline({ messages: () => [entry], activeTurn: () => null })().map((item) => item.content);
            },
          });
        },
      }),
    );
  };
  const run = { taskId: "tSk234", occurrenceId: "rUn234", scheduledFor: "2026-10-16T14:30:00Z", trigger: "scheduled" as const };

  test("a retired stopped run preserves its original text without executable controls", () => {
    const html = routineLine(
      "Stopped while the routine was running. Already done: Created note Weekly; Nothing was undone.",
      { ...run, stop: { cause: "paused", done: ["Notiz „Woche“ angelegt"] } },
      "de",
    );
    expect(html).toContain("Stopped while the routine was running. Already done: Created note Weekly; Nothing was undone.");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("tSk234");
  });

  test("a stop before any change says so", () => {
    const html = routineLine(
      "Stopped while the routine was running. Nothing was undone.",
      { ...run, stop: { cause: "deleted", done: [] } },
      "en",
    );
    expect(html).toContain("Stopped while the routine was running. Nothing was undone.");
  });

  test("a run that needs the person shows the reason sentence, not the raw error", () => {
    const reasonOnly = routineLine(
      "Der letzte Lauf ist fehlgeschlagen.",
      { ...run, reason: { code: "rights_changed", at: "2026-10-16T14:30:00Z" }, reasonOnly: true },
      "en",
    );
    expect(reasonOnly).toContain("Der letzte Lauf ist fehlgeschlagen.");
    expect(reasonOnly).not.toContain("<button");
    const withAnswer = routineLine(
      "I updated two of three invoices.",
      { ...run, reason: { code: "failed", at: "2026-10-16T14:30:00Z" } },
      "en",
    );
    expect(withAnswer).toContain("I updated two of three invoices.");
    expect(withAnswer).toContain("The last run failed.");
    expect(withAnswer).not.toContain("<button");
  });
});

describe("assistant activity width", () => {
  const reasoning: AiTurnBlock = { id: "thinking-1", kind: "thinking", text: "Convert the Markdown first." };
  const pdfTool: AiTurnBlock = { id: "tool-call-1", kind: "tool", callId: "call-1", name: "markdown_to_pdf", status: "running" };
  const answer: AiTurnBlock = { id: "text-1", kind: "text", text: "Here is the PDF." };
  const compaction: AiTurnBlock = { id: "compaction", kind: "compaction", status: "completed" };
  const persistedReasoning: AiStoredMessage = {
    id: "stored-1",
    shortId: "stored1",
    conversationId: "chat",
    seq: 1,
    kind: "message",
    message: {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Convert the Markdown first." },
        { type: "text", text: "Here is the PDF." },
      ],
    },
    loopId: "turn-1",
    modelId: null,
    providerModel: null,
    usage: null,
    stopReason: "stop",
    loopAggregate: null,
    loopDoneReason: null,
    compactedAt: null,
    meta: null,
    createdAt: "2026-09-27T12:00:00Z",
  };
  const renderChat = (locale: string, messages: AiStoredMessage[], blocks?: AiTurnBlock[]) =>
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          const items = createAiChatTimeline({
            messages: () => messages,
            activeTurn: () => (blocks ? { turnId: "turn-1", attempt: 1, seq: 2, status: "running", blocks, modelId: null } : null),
          })();
          return createComponent(Chat.Timeline, { items, scrollFade: false });
        },
      }),
    );
  const renderTurn = (blocks: AiTurnBlock[], locale = "en") => renderChat(locale, [], blocks);
  const messageClass = (html: string) => html.match(/<article class="(k2b-chat-message[^"]*)"/)?.[1]?.trim();

  test("spans the column for a turn with work and keeps the reading width for prose and reasoning", () => {
    const withWork = renderTurn([reasoning, pdfTool]);

    expect(withWork).toContain("Creating a PDF");
    expect(messageClass(withWork)).toBe("k2b-chat-message ai-chat-message-wide");
    expect(messageClass(renderTurn([compaction]))).toBe(messageClass(withWork));
    // Prose and reasoning without tools have no work line.
    expect(messageClass(renderTurn([answer]))).toBe("k2b-chat-message");
    expect(messageClass(renderTurn([reasoning, answer]))).toBe("k2b-chat-message");
    expect(messageClass(renderChat("en", [persistedReasoning]))).toBe("k2b-chat-message");
    expect(renderChat("en", [persistedReasoning])).not.toContain("Convert the Markdown first.");
  });

  test("names the current step in the request locale", () => {
    expect(renderTurn([reasoning, pdfTool], "de")).toContain("Erstellt ein PDF");
    expect(renderTurn([{ ...pdfTool, status: "completed" }, reasoning], "de")).toContain("Denkt nach");
    expect(renderTurn([{ ...pdfTool, status: "completed" }, reasoning], "en")).toContain("Thinking");
  });
});

describe("turn places in the reader's language", () => {
  const renderPlaces = (
    blocks: AiTurnBlock[],
    options: { locale?: string; phase?: AiTurnPhase; workedMs?: number; timeZone?: string } = {},
  ) => {
    const phase = options.phase ?? "completed";
    return renderToString(() =>
      createComponent(LocaleProvider, {
        locale: options.locale ?? "en",
        get children() {
          return createComponent(AiReaderTimeZoneProvider, {
            value: options.timeZone,
            get children() {
              return createComponent(AiTurnView, {
                segment: () => ({
                  id: "ai-turn:turn-1:start",
                  turnId: "turn-1",
                  phase,
                  layout: layoutAiTurn(blocks, { phase }),
                  earlier: false,
                  duration: () => (options.workedMs === undefined ? null : { workedMs: options.workedMs, waitingMs: null }),
                }),
                disclosureState: createAiToolDisclosureState(),
              });
            },
          });
        },
      }),
    );
  };
  const mail = (result: unknown): Extract<AiTurnBlock, { kind: "tool" }> => ({
    id: "tool-send",
    kind: "tool",
    callId: "send",
    name: "mail__action__send",
    status: "completed",
    result,
    presentation: {
      kind: "capability",
      appId: "mail",
      appName: "E-Mail",
      appIcon: "ti ti-mail",
      title: "E-Mail senden",
      capabilityKind: "action",
    },
  });
  const table = (summary: string) => ({
    data: { rows: [{ name: "Inventar" }] },
    presentation: { kind: "table", rowsPath: ["rows"], columns: [{ path: ["name"], label: "Name" }] },
    summary,
    links: [{ rel: "open", href: "/app/grids/query?id=q1" }],
  });

  test.each(["en", "de"])("receipt outcome times stay on one line in %s, absent while running or unavailable", (locale) => {
    const at = "2026-10-07T10:23:45.000Z";
    const receipt = { ...mail({ summary: "Sent email" }), approved: true };
    for (const status of ["completed", "failed", "rejected"] as const) {
      const html = renderPlaces([{ ...receipt, status, at }], { locale, timeZone: "Europe/Berlin" });
      expect(quietReceipt(html)).toContain("12:23");
      expect(quietReceipt(html)).not.toMatch(/^\s*·/);
      expect(html.match(/data-approval-frame=""/g)).toHaveLength(1);
    }
    // Outside a browser and without a reader time zone, the time stays in UTC.
    expect(quietReceipt(renderPlaces([{ ...receipt, at }], { locale }))).toContain("10:23");
    expect(renderPlaces([receipt], { locale, timeZone: "Europe/Berlin" })).not.toContain("12:23");
    const running = renderPlaces([{ ...receipt, status: "running" }], { locale, phase: "running", timeZone: "Europe/Berlin" });
    expect(running).toContain(locale === "de" ? "Wird ausgeführt" : "Running");
    expect(quietReceipt(running)).not.toMatch(/\d{2}:\d{2}/);
  });
  test.each(["en", "de"])("an expired chat approval names the reason once in %s", (locale) => {
    const expired = locale === "de" ? "Die Frage ist abgelaufen." : "The question expired.";
    const html = renderPlaces([{ ...mail({}), status: "running", approved: false }], { locale, phase: "completed" });
    expect(html.split(expired)).toHaveLength(2);
    expect(quietReceipt(html)).toBe("");
  });

  test("server-rendered history shows the receipt time in the reader's time zone", () => {
    const stored = (seq: number, message: AiStoredMessage["message"], meta: AiStoredMessage["meta"] = null): AiStoredMessage => ({
      id: `stored-${seq}`,
      shortId: `stored${seq}`,
      conversationId: "chat",
      seq,
      kind: "message",
      message,
      loopId: "turn-1",
      modelId: null,
      providerModel: null,
      usage: null,
      stopReason: null,
      loopAggregate: null,
      loopDoneReason: null,
      compactedAt: null,
      meta,
      createdAt: "2026-10-07T10:23:45.000Z",
    });
    const messages = [
      stored(1, { role: "assistant", content: [{ type: "tool_call", id: "send", name: "send_email", args: {} }] }),
      stored(
        2,
        { role: "tool_result", callId: "send", name: "send_email", result: {}, isError: false },
        { toolOutcomes: { send: "approved" } },
      ),
      stored(3, { role: "assistant", content: [{ type: "text", text: "Done." }] }),
    ];
    const html = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "en",
        get children() {
          const items = createAiChatTimeline({ messages: () => messages, activeTurn: () => null, timeZone: "Europe/Berlin" })();
          return createComponent(Chat.Timeline, { items, scrollFade: false });
        },
      }),
    );
    expect(quietReceipt(html)).toContain("12:23");
  });

  test("labels receipt links without a title in the reader's language", () => {
    const result = {
      summary: "E-Mail an Jana Berger gesendet",
      links: [
        { rel: "open", href: "/app/mail/MbA123?conversation=c1" },
        { rel: "edit", href: "/app/mail/MbA123/drafts/d1" },
        { rel: "download", href: "/app/mail/MbA123/attachments/a1" },
      ],
    };
    const german = renderPlaces([mail(result)], { locale: "de" });
    expect(german).toContain("E-Mail an Jana Berger gesendet");
    for (const label of ["Öffnen", "Bearbeiten", "Herunterladen"]) expect(german).toContain(`>${label}</span>`);
    expect(german).not.toMatch(/>(Open|Edit|Download)<\/span>/);
    expect(renderPlaces([mail(result)], { locale: "en" })).toContain(">Open</span>");
  });

  test("Gustav groups figures and keeps the chart in the answer, including older drawings", () => {
    const card = (id: string, args: Record<string, unknown>, stored = true): AiTurnBlock => {
      const result = stored ? cardToolResult(args) : { displayed: true };
      return {
        id,
        kind: "tool",
        callId: id,
        name: "card",
        args,
        status: "completed",
        result,
        view: capabilityResultView(result) ?? undefined,
      };
    };
    const figures = [
      card("c1", { title: "Girokonto", value: "2.481,20 €", trendValue: "+312,00 €", trendLabel: "seit 01.11." }),
      card("c2", { title: "Tagesgeld", value: "12.050,00 €", caption: "2,1 % Zins" }),
      card("c3", { title: "Kreditkarte", value: "−312,45 €", caption: "Abbuchung 28.11." }),
    ];
    const chartArgs = {
      kind: "bar",
      title: "Ausgaben",
      data: [
        { label: "Okt", value: 3 },
        { label: "Nov", value: 4 },
      ],
    };
    const chartResult = chartToolResult(chartArgs);
    const chart: AiTurnBlock = {
      id: "g1",
      kind: "tool",
      callId: "g1",
      name: "chart",
      args: chartArgs,
      status: "completed",
      result: chartResult,
      view: capabilityResultView(chartResult) ?? undefined,
    };
    const html = renderPlaces([...figures, chart], { locale: "de" });
    // No origin line above either; the figures are one flat row with Copy and Maximize at its end.
    expect(html).not.toContain("<strong>Gustav</strong>");
    expect(html.split('data-kind="Stats"').length - 1).toBe(1);
    expect(html).toContain('class="k2-ui cloud-block-figures"');
    expect(html).toContain('aria-label="Kennzahlen kopieren"');
    expect(html).toContain('aria-label="Maximieren"');
    // Each figure and its label appear together on the first render.
    for (const [label, value] of [
      ["Girokonto", "2.481,20 €"],
      ["Tagesgeld", "12.050,00 €"],
      ["Kreditkarte", "−312,45 €"],
    ])
      expect(html).toMatch(new RegExp(`${label}</dt><dd class="v"[^>]*>${value}</dd>`));
    expect(html).toContain('data-kind="Chart"');
    expect(html).not.toContain("ti ti-mood");
    // The frame reads the time in the reader's zone, as every time in the chat does: 10:47 UTC is 11:47 in Berlin. The
    // Lightbox names it ("Gustav · Diagramm · Stand 15.11., 11:47").
    const Probe = () => useBlockFrame()?.asOf ?? "";
    const berlin = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(AiReaderTimeZoneProvider, {
            value: "Europe/Berlin",
            get children() {
              return createComponent(ViewFrame, {
                origin: { name: "Gustav", icon: "ti ti-moustache" },
                title: "Diagramm",
                at: "2026-11-15T10:47:00.000Z",
                data: {},
                get children() {
                  return createComponent(Probe, {});
                },
              });
            },
          });
        },
      }),
    );
    expect(berlin).toContain("Stand 15.11., 11:47");
    expect(berlin).not.toContain("10:47");
    // An older stored card or chart without a view keeps the tool's own drawing.
    const old = renderPlaces([card("o1", { title: "Girokonto", value: "2.481,20 €" }, false)], { locale: "de" });
    expect(old).not.toContain("cloud-capability-view");
    expect(old).toContain("2.481,20 €");
    // Key figures asked for as `stat` charts stand as the same flat row under the head "Kennzahlen", not as islands.
    const statArgs = {
      title: "Logistik – Kennzahlen",
      layout: "grid",
      charts: [
        { kind: "stat", title: "Offene Aufgaben", value: 1366 },
        { kind: "stat", title: "Diese Woche fällig", value: 3, subtitle: "15. – 21.11." },
        { kind: "stat", title: "Ohne Fälligkeit", value: 1363 },
      ],
    };
    const statResult = chartToolResult(statArgs);
    const stats = renderPlaces(
      [{ ...chart, id: "s1", callId: "s1", args: statArgs, result: statResult, view: capabilityResultView(statResult) ?? undefined }],
      { locale: "de" },
    );
    expect(stats.split('data-kind="Stats"').length - 1).toBe(1);
    expect(stats).not.toContain('data-kind="Chart"');
    for (const label of ["Offene Aufgaben", "Diese Woche fällig", "Ohne Fälligkeit"]) expect(stats).toContain(`${label}</dt>`);
  });

  test("a query's table stands under Cloud's head, and an action's table shows its summary and links once", () => {
    const query: AiTurnBlock = {
      id: "tool-query",
      kind: "tool",
      callId: "query",
      name: "grids__query__gql_dot_execute",
      status: "completed",
      result: table("3 Zeilen aus Inventar"),
      view: capabilityResultView(table("3 Zeilen aus Inventar")) ?? undefined,
      presentation: {
        kind: "capability",
        appId: "grids",
        appName: "Grids",
        appIcon: "ti ti-table",
        title: "Abfrage ausführen",
        capabilityKind: "query",
      },
    };
    const html = renderPlaces([query], { locale: "de" });
    // No origin line: the table's own head carries Copy and Maximize; the Lightbox names Grids.
    expect(html).not.toContain("<strong>Grids</strong>");
    expect(html).toContain('aria-label="Tabelle kopieren"');
    expect(html).toContain('aria-label="Maximieren"');
    expect(html).toContain("<table");

    // An action that returns a table shows its summary and links in its receipt, not twice.
    const action = renderPlaces(
      [{ ...mail(table("Export erstellt")), view: capabilityResultView(table("Export erstellt")) ?? undefined }],
      { locale: "de" },
    );
    expect(action.split("Export erstellt").length).toBe(2);
    expect(action.split('href="/app/grids/query?id=q1"').length).toBe(2);
    expect(action).toContain("<table");
  });

  test("a failed turn says that it was interrupted", () => {
    const blocks: AiTurnBlock[] = [
      { id: "text-1", kind: "text", text: "Now I build the dashboard." },
      // A step that names nothing it did, so the line says how long the turn worked.
      { id: "tool-run", kind: "tool", callId: "run", name: "memory", status: "completed", result: {} },
    ];
    const english = renderPlaces(blocks, { phase: "failed", workedMs: 240_000 });
    expect(english).toMatch(/ai-turn-work__sentence[^>]*>(?:<!--[^>]*-->)*Interrupted</);
    expect(english).toMatch(/k2b-chat-activity__duration[^>]*>(?:<!--[^>]*-->)*4 min/);
    expect(english).toContain('aria-label="Worked 4 minutes, interrupted, 1 step"');
    expect(english).not.toContain("Now I build the dashboard.");
    expect(renderPlaces(blocks, { phase: "failed", workedMs: 240_000, locale: "de" })).toMatch(
      /ai-turn-work__sentence[^>]*>(?:<!--[^>]*-->)*Abgebrochen</,
    );
    expect(renderPlaces(blocks, { phase: "stopped", workedMs: 240_000 })).toMatch(/ai-turn-work__sentence[^>]*>(?:<!--[^>]*-->)*Stopped</);
    expect(renderPlaces(blocks, { workedMs: 240_000 })).not.toMatch(/interrupted|stopped/);
  });
});

describe("Code check steps", () => {
  const check = (id: string, result: unknown, isError = false): AiTurnBlock => ({
    id,
    kind: "tool",
    callId: id,
    name: "code_check",
    args: { codeId: "c_1234" },
    status: "completed",
    result,
    isError,
  });
  /** Core's check result around the checker's own contract, with no manifest while it has diagnostics. */
  const checked = (diagnostics: number) => ({
    version: 1,
    result: CodeCheckResultSchema.parse(
      diagnostics === 0
        ? {
            ok: true,
            diagnostics: [],
            bundle: "export {};",
            manifest: {
              version: 1,
              entrypoints: [],
              permissions: [],
              ai: false,
              hashes: { source: "a".repeat(64), sdk: "b".repeat(64), bundle: "c".repeat(64) },
            },
            permissions: [],
          }
        : {
            ok: false,
            diagnostics: Array.from({ length: diagnostics }, (_, index) => ({
              code: "TS2339",
              message: "Property does not exist.",
              file: "code.ts",
              line: index + 1,
              column: 1,
            })),
          },
    ),
    manifest: null,
    permissions: [],
  });
  const viewed = (path: string, mediaType = "image/png", status: "completed" | "failed" = "completed"): AiTurnBlock => ({
    id: `view-${path}`,
    kind: "tool",
    callId: `view-${path}`,
    name: "view_image",
    args: { path },
    status,
    isError: status === "failed",
    result: { path, mediaType, description: "A budget table with three rows.\nThe totals line up." },
  });
  const renderExpanded = (
    blocks: AiTurnBlock[],
    options: { locale?: string; open?: string[]; openFile?: boolean; files?: boolean } = {},
  ) => {
    const disclosureState = createAiToolDisclosureState();
    for (const id of ["work:ai-turn:turn-1:start", ...(options.open ?? [])]) disclosureState.set(id, true);
    return renderToString(() =>
      createComponent(LocaleProvider, {
        locale: options.locale ?? "en",
        get children() {
          return createComponent(AiChatActionsProvider, {
            actions:
              options.files === false
                ? {}
                : {
                    fileUrl: (path: string) => `/files/content?path=${encodeURIComponent(path)}`,
                    ...(options.openFile === false ? {} : { onOpenFile: () => undefined }),
                  },
            get children() {
              return createComponent(AiTurnView, {
                segment: () => ({
                  id: "ai-turn:turn-1:start",
                  turnId: "turn-1",
                  phase: "completed",
                  layout: layoutAiTurn(blocks, { phase: "completed" }),
                  earlier: false,
                  duration: () => ({ workedMs: 60_000, waitingMs: null }),
                }),
                disclosureState,
              });
            },
          });
        },
      }),
    );
  };

  test("a step row and its receipt keep rendering when a date field holds no real day, and memory keeps its target", () => {
    const send: AiTurnBlock = {
      id: "send",
      kind: "tool",
      callId: "send",
      name: "acme__action__send",
      status: "completed",
      approved: true,
      args: { sendAt: "2026-13-45" },
      result: { data: {} },
      presentation: {
        kind: "capability",
        appId: "acme",
        appName: "Acme",
        appIcon: "ti ti-mail",
        title: "Send email",
        capabilityKind: "action",
        sentences: { approval: "Send email at {input.sendAt}", done: "Sent email at {input.sendAt}" },
        fields: [{ path: "input.sendAt", label: "Delivery time", format: "date-time" }],
      },
    };
    const memory: AiTurnBlock = {
      id: "memory",
      kind: "tool",
      callId: "memory",
      name: "memory",
      status: "completed",
      args: { action: "search", query: "invoice" },
      result: { ok: true, message: "Found 1 memory." },
    };
    const html = renderExpanded([send, memory, { id: "final", kind: "text", text: "Done." }], { open: ["group:send"] });
    expect(html.split("Sent email at 2026-13-45").length - 1).toBeGreaterThanOrEqual(2);
    // Memory searches, adds, and forgets: its row names the query instead of one sentence for every call.
    expect(html).toContain("invoice");
  });

  test("names the outcome of a check in words and with its own icon", () => {
    const blocks = [
      check("check-failed", checked(3)),
      check("check-passed", checked(0)),
      { id: "final", kind: "text", text: "Done." } satisfies AiTurnBlock,
    ];
    const english = renderExpanded(blocks, { open: ["group:check-failed"] });
    expect(english).toContain("3 findings");
    expect(english).toContain('<strong title="Checks">Checks</strong><small>successful</small>');
    expect(english).toContain("ti-alert-triangle");
    expect(english).toContain("ti-circle-check");
    expect(english).not.toContain('data-tone="danger"');

    const german = renderExpanded(blocks, { locale: "de", open: ["group:check-failed"] });
    expect(german).toContain("Prüft");
    expect(german).toContain("3 Befunde");
    expect(german).toContain("erfolgreich");
    expect(german).not.toMatch(/Checks|findings|successful/);

    // A check that could not run answers with Core's error and is a failed step, not a passed or failed check.
    const broken = renderExpanded([
      check("check-broken", {
        version: 1,
        error: { code: "BAD_INPUT", message: "Code request exceeds the checker budget.", details: null },
      }),
    ]);
    expect(broken).toContain("failed");
    expect(broken).not.toMatch(/passed|findings/);
  });

  test("a failed step shows the error sign in danger instead of the feat/code sign; a passed step keeps its sign", () => {
    const step = (id: string, name: string, result: unknown): AiTurnBlock => ({
      id,
      kind: "tool",
      callId: id,
      name,
      args: { codeId: "c_1234" },
      status: "completed",
      result,
    });
    const html = renderExpanded(
      [
        step("tested", "code_test", { version: 1, mode: "test", ok: false, error: null, diagnostics: [], cases: [] }),
        step("written", "code_write", { version: 1 }),
        { id: "final", kind: "text", text: "Done." } satisfies AiTurnBlock,
      ],
      { locale: "de", open: ["group:tested"] },
    );
    const rows = html.split("<details").slice(1);
    const failed = rows.find((row) => row.includes("Probiert Beispiele aus"))!;
    const written = rows.find((row) => row.includes("Schreibt die Änderung"))!;
    expect(failed).toContain("ti-alert-circle");
    expect(failed).toContain('data-tone="danger"');
    expect(failed).toContain("fehlgeschlagen");
    expect(failed).not.toContain("cloud-featcode");
    expect(written).not.toContain('data-tone="danger"');
    expect(written).toContain("cloud-featcode");
  });

  test("names every Code step by what happens in the reader's language", () => {
    const blocks: AiTurnBlock[] = ["code_init", "code_sdk", "code_write", "code_test", "code_check"].map((name) => ({
      id: `tool-${name}`,
      kind: "tool",
      callId: name,
      name,
      args: {},
      status: "completed",
      result: {},
    }));
    const submit: AiTurnBlock = {
      id: "tool-submit",
      kind: "tool",
      callId: "submit",
      name: "code_submit",
      args: { codeId: "c_1234" },
      status: "completed",
      result: { version: 1, submission: { version: { id: "v-3", number: 3 } } },
    };
    // Inspect every label independently: a long work list renders only its newest six rows until opened further.
    const german = [...blocks, submit, viewed("/checks/abc/desktop.png")]
      .map((block) => renderExpanded([block], { locale: "de" }))
      .join("");
    for (const label of [
      "Legt die Automation an",
      "Schlägt nach, was Apps anbieten",
      "Schreibt die Änderung",
      "Probiert Beispiele aus",
      "Prüft",
      "Reicht Version 3 ein",
      "Bild ansehen",
    ])
      expect(german).toContain(label);
    expect(german).not.toMatch(/Code init|Code sdk|Code write|Code submit|App-Prüfung|View image/);
  });

  test("names built-in tools a tool search found in the reader's language and keeps capability titles", () => {
    const search: AiTurnBlock = {
      id: "search-studio",
      kind: "tool",
      callId: "search-studio",
      name: "search_tools",
      args: { query: "check app" },
      status: "completed",
      result: {
        tools: [
          { name: "code_check", title: "Code Check", description: "Check a Studio app.", kind: "builtin" },
          { name: "contacts__query__search", title: "Kontakte suchen", description: "Find contacts.", kind: "query", appId: "contacts" },
        ],
      },
    };
    const german = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(AiTurnBlockView, { block: search, turnId: "turn-1" });
        },
      }),
    );
    expect(german).toContain("Prüft");
    expect(german).toContain("Kontakte suchen");
    expect(german).not.toContain("Code Check");
  });

  test("shows the image a step looked at as a lazy thumbnail that opens larger", () => {
    const html = renderExpanded([viewed("/checks/abc/desktop.png")], { open: ["view-/checks/abc/desktop.png"] });
    expect(html).toContain('class="ai-step-image focus-ui"');
    expect(html).toContain('aria-label="Open image desktop.png"');
    expect(html).toContain(`src="/files/content?path=${encodeURIComponent("/checks/abc/desktop.png")}"`);
    expect(html).toContain('alt="A budget table with three rows."');
    expect(html).toContain('loading="lazy"');
    // The button's name is the action; the image's alt text stays its description.
    const describedBy = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(describedBy).toBeTruthy();
    expect(html).toMatch(new RegExp(`<img[^>]*id="${describedBy}"[^>]*alt="A budget table with three rows."`));
    // The thumbnail grows in below the input and output, so a result arriving in an open step moves nothing above it.
    expect(html.indexOf("ai-step-image")).toBeGreaterThan(html.indexOf('role="region"'));

    // Without a host file viewer the thumbnail is only an image; the German reader gets a German button name.
    const plain = renderExpanded([viewed("/checks/abc/desktop.png")], { open: ["view-/checks/abc/desktop.png"], openFile: false });
    expect(plain).toContain('<div class="ai-step-image">');
    expect(plain).not.toContain('<button type="button" class="ai-step-image');
    expect(renderExpanded([viewed("/checks/abc/desktop.png")], { open: ["view-/checks/abc/desktop.png"], locale: "de" })).toContain(
      'aria-label="Bild desktop.png öffnen"',
    );

    // A host without chat file URLs, such as a background run transcript, shows no empty box.
    expect(renderExpanded([viewed("/checks/abc/desktop.png")], { open: ["view-/checks/abc/desktop.png"], files: false })).not.toContain(
      "ai-step-image",
    );

    // A folder of the chat may have any name: /project is one like the others since Projects are gone.
    const inProject = viewed("/project/plan.png");
    expect(renderExpanded([inProject], { open: [inProject.id] })).toMatch(/<img[^>]*src="[^"]*%2Fproject%2Fplan\.png"/);

    // Folded steps load nothing; PDFs and failed calls have no chat image to show.
    expect(renderExpanded([viewed("/checks/abc/desktop.png")])).not.toContain("<img");
    const pdf = viewed("/checks/report.pdf", "application/pdf");
    expect(renderExpanded([pdf], { open: [pdf.id] })).not.toContain("ai-step-image");
    const failed = viewed("/checks/abc/desktop.png", "image/png", "failed");
    expect(renderExpanded([failed], { open: [failed.id] })).not.toContain("ai-step-image");
  });
});

test("presented views reserve inline frames and escape summary text", () => {
  for (const view of [
    { view: "chart", kind: "bar", title: '<img src=x onerror="bad()">', subtitle: "Orders" },
    { view: "table", title: '<img src=x onerror="bad()">', rows: 12, columns: 2, footer: false },
  ]) {
    const path = "/views/result-12345678.view.json";
    const block: AiTurnBlock = {
      id: "view",
      kind: "tool",
      name: "present",
      callId: "view",
      args: { path },
      status: "completed",
      result: { path, view },
    };
    const html = renderToString(() => createComponent(AiTurnBlockView, { block, turnId: "turn" }));
    expect(html).toContain('data-view-path="/views/result-12345678.view.json"');
    expect(html).toContain("Loading");
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("Download");
    expect(html).toContain("height:");
  }
});

test("a presented explorer reserves its title, control rows and 18rem viewport before loading its file", () => {
  for (const controls of [
    { step: true, filter: true, compare: true },
    { step: true, filter: false, compare: false },
    { step: false, filter: true, compare: false },
    { step: true, filter: false, compare: true },
    { step: false, filter: false, compare: false },
  ]) {
    const path = "/views/explorer-12345678.view.json";
    const block: AiTurnBlock = {
      id: "explorer",
      kind: "tool",
      name: "present",
      callId: "explorer",
      args: { path },
      status: "completed",
      result: {
        path,
        view: {
          view: "explorer",
          title: "Offers by region",
          rows: 72,
          columns: 5,
          views: [{ id: "offers", label: "Offers", kind: "line" }],
          ...controls,
        },
      },
    };
    const html = renderToString(() => createComponent(AiTurnBlockView, { block, turnId: "turn" }));
    expect(html).toContain(`data-view-path="${path}"`);
    expect(html).toContain(">Offers by region</h3>");
    expect(html).toContain("Loading");
    expect(html).toMatch(/class="k2b-chart-explorer__viewport"[^>]*style="height:18rem"/);
    expect(html.includes("k2b-chart-explorer__legend")).toBe(controls.step || controls.filter);
    expect(html.includes('type="range"')).toBe(controls.step);
    expect(html.includes("k2b-filter-chip ")).toBe(controls.filter);
    expect(html.includes("ti ti-pin")).toBe(controls.compare);
    if (controls.step || controls.filter) {
      expect(html.indexOf("k2b-chart-explorer__legend")).toBeGreaterThan(html.indexOf("</header>"));
      expect(html.indexOf("k2b-chart-explorer__legend")).toBeLessThan(html.indexOf("k2b-chart-explorer__viewport"));
    }
    expect(html).not.toContain("data-chart-datum");
  }
});

test("a view file shows its own heading and loads on demand", () => {
  const path = "/views/orders-12345678.view.json";
  const block: AiTurnBlock = {
    id: "view",
    kind: "tool",
    name: "present",
    callId: "view",
    args: { path },
    status: "completed",
    result: { path, view: { view: "table", title: "Orders", rows: 3, columns: 2, footer: false } },
  };
  const html = renderToString(() => createComponent(AiTurnBlockView, { block, turnId: "turn" }));
  expect(html).toContain('class="cloud-capability-view"');
  // No origin line: the table's head holds Copy and Maximize from the first frame, while the file still loads.
  expect(html).not.toContain("<strong>Gustav</strong>");
  expect(html).toContain('aria-label="Copy table"');
  expect(html).toContain('aria-label="Maximize"');
  expect(html).toContain(`data-view-path="${path}"`);
  expect(html).toContain("Loading");
  // View files use the same layout wrapper as app results. Chat styles remove its decoration.
  expect(html).toMatch(/class="k2b-paper k2b-dashboard-frame\s*"[^>]*><div data-view-path/);
  const chart = renderToString(() =>
    createComponent(AiTurnBlockView, {
      block: { ...block, result: { path, view: { view: "chart", kind: "line", title: "Orders" } } },
      turnId: "turn",
    }),
  );
  expect(chart).toMatch(/class="k2b-paper k2b-dashboard-frame\s*"[^>]*><div data-view-path/);
});

test("present without a valid view reference stays a file chip", () => {
  for (const result of [
    { path: "/views/result.view.json", size: 10 },
    { path: "/views/result.json", view: { view: "table", title: "Rows", rows: 0, columns: 1, footer: false } },
    { path: "/elsewhere/result.view.json", view: { view: "table", title: "Rows", rows: 0, columns: 1, footer: false } },
    { path: "/views/result.view.json", view: { view: "table", title: "Rows", rows: 0, columns: 0, footer: false } },
  ]) {
    const block: AiTurnBlock = {
      id: "file",
      kind: "tool",
      name: "present",
      callId: "file",
      args: { path: result.path },
      status: "completed",
      result,
    };
    const html = renderToString(() => createComponent(AiTurnBlockView, { block, turnId: "turn" }));
    expect(html).not.toContain("data-view-path");
    expect(html).toContain(result.path);
  }
});

test("a running view present leaves the result slot empty until its summary sizes the view", () => {
  const running = (path: string): AiTurnBlock => ({
    id: path,
    kind: "tool",
    name: "present",
    callId: path,
    args: { path },
    status: "running",
  });
  const view = renderToString(() =>
    createComponent(AiTurnBlockView, { block: running("/views/result-12345678.view.json"), turnId: "turn" }),
  );
  expect(view).not.toContain("Preparing file");
  expect(view).not.toContain("data-view-path");
  // Ordinary files keep their one-line activity, which the file chip replaces at the same height.
  const file = renderToString(() => createComponent(AiTurnBlockView, { block: running("/report.pdf"), turnId: "turn" }));
  expect(file).toContain("Preparing file");
});

test("view references stay plain text without a host action", async () => {
  const { ReferenceText } = await import("./reference-text");
  const html = renderToString(() => createComponent(ReferenceText, { text: "Product", reference: { type: "spaces.item", id: "product" } }));
  expect(html).toBe("Product");
});

test("an empty explorer keeps the summary's slider, filter and comparison rows", async () => {
  const { CloudExplorerView } = await import("./explorer-block");
  const { cloudAiViewSummary, parseCloudAiView } = await import("../view-block");
  const input = parseCloudAiView({
    view: "explorer",
    title: "Empty dataset",
    columns: [
      { id: "x", type: "number" },
      { id: "y", type: "number" },
      { id: "year", type: "text" },
      { id: "region", type: "text" },
    ],
    rows: [],
    views: [{ id: "trend", label: "Trend", kind: "line", x: "x", y: "y" }],
    controls: { step: "year", filter: "region", compare: true },
  });
  if (!input) throw new Error("Invalid empty explorer");
  const summary = cloudAiViewSummary(input);
  if (summary.view !== "explorer" || input.view !== "explorer") throw new Error("Expected explorer");
  for (const value of [undefined, input]) {
    const html = renderToString(() => createComponent(CloudExplorerView, { summary, input: value }));
    expect(html).toContain('type="range"');
    expect(html).toContain("k2b-filter-chip");
    expect(html).toContain("k2b-chart-explorer__pin");
    expect(html).toMatch(/<button[^>]*k2b-chart-explorer__pin[^>]*disabled/);
  }
});

test("an explorer view without a drawable value in the shown rows says so in the reader's language", async () => {
  const { CloudExplorerView } = await import("./explorer-block");
  const { cloudAiViewSummary, parseCloudAiView } = await import("../view-block");
  const { LocaleProvider } = await import("@k2b/ui");
  // The last step, shown first, has rows but no y value to plot.
  const input = parseCloudAiView({
    view: "explorer",
    title: "Sparse dataset",
    columns: [
      { id: "year", type: "text" },
      { id: "x", type: "number" },
      { id: "y", type: "number" },
    ],
    rows: [
      { year: "2025", x: 1, y: 5 },
      { year: "2025", x: 2, y: 6 },
      { year: "2026", x: 1, y: null },
      { year: "2026", x: 2, y: null },
    ],
    views: [{ id: "trend", label: "Trend", kind: "scatter", x: "x", y: "y" }],
    controls: { step: "year" },
  });
  if (!input || input.view !== "explorer") throw new Error("Invalid sparse explorer");
  const summary = cloudAiViewSummary(input);
  if (summary.view !== "explorer") throw new Error("Expected explorer");
  const html = renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(CloudExplorerView, { summary, input });
      },
    }),
  );
  expect(html).toContain("Diese Ansicht lässt sich für diese Auswahl nicht zeichnen.");
  expect(html).not.toContain("data-chart-datum");
});

test("the series filter shows chart colors only when the shown view colors its series by the filter column", async () => {
  const { CloudExplorerView } = await import("./explorer-block");
  const { cloudAiViewSummary, parseCloudAiView } = await import("../view-block");
  const swatches = (views: unknown[]) => {
    const input = parseCloudAiView({
      view: "explorer",
      title: "Offers",
      columns: [
        { id: "region", type: "text" },
        { id: "month", type: "number" },
        { id: "count", type: "number" },
      ],
      rows: [
        { region: "North", month: 1, count: 3 },
        { region: "North", month: 2, count: 4 },
        { region: "South", month: 1, count: 5 },
        { region: "South", month: 2, count: 6 },
      ],
      views,
      controls: { filter: "region" },
    });
    if (!input || input.view !== "explorer") throw new Error("Invalid explorer");
    const summary = cloudAiViewSummary(input);
    if (summary.view !== "explorer") throw new Error("Expected explorer");
    return renderToString(() => createComponent(CloudExplorerView, { summary, input })).split("k2b-dropdown__color").length - 1;
  };
  expect(swatches([{ id: "trend", label: "Trend", kind: "line", x: "month", y: "count", series: "region" }])).toBe(2);
  // Without a series column every line is one region mix, so a region color would describe nothing the chart draws.
  expect(swatches([{ id: "trend", label: "Trend", kind: "line", x: "month", y: "count" }])).toBe(0);
});

test("Code-started turns show their localized origin beside the prompt", () => {
  const entry: AiStoredMessage = {
    id: "code-input",
    shortId: "Input2",
    conversationId: "chat",
    seq: 1,
    kind: "message",
    message: { role: "user", content: [{ type: "text", text: "Review my open work." }] },
    loopId: "turn",
    modelId: null,
    providerModel: null,
    usage: null,
    stopReason: null,
    loopAggregate: null,
    loopDoneReason: null,
    compactedAt: null,
    createdAt: "2026-11-07T09:00:00Z",
    meta: null,
  };
  // The origin stands in the message's source chip (v6 F11), named from the turn's Code record when no writer origin was
  // stored with it; the prompt stays the message's text.
  for (const [title, label] of [
    ["Morning review", "Started by Code Morning review"],
    ["Morgenübersicht", "Gestartet von Code Morgenübersicht"],
  ] as const) {
    const attributed = {
      ...entry,
      meta: { codeOrigin: { codeId: "c_morning", title, runId: "run", requestId: "request", label } },
    };
    const html = renderToString(() =>
      createComponent(AiChatActionsProvider, {
        actions: {},
        get children() {
          return createAiChatTimeline({ messages: () => [attributed], activeTurn: () => null })().map((item) =>
            item.kind === "message" ? [item.source, item.content] : item.content,
          );
        },
      }),
    );
    expect(html).toContain(`From Code “${title}”`);
    expect(html).toContain('data-kind="automation"');
    expect(html).not.toContain("<a ");
    expect(html).toContain("Review my open work.");
  }
  renderToString(() =>
    createComponent(AiChatActionsProvider, {
      actions: {},
      get children() {
        const imageOnly: AiStoredMessage = {
          ...entry,
          message: {
            role: "user",
            content: [{ type: "text", text: aiAttachmentMarker({ path: "/image.png", mediaType: "image/png", size: 32 }) }],
          },
        };
        const item = createAiChatTimeline({ messages: () => [imageOnly], activeTurn: () => null })()[0];
        expect(item?.kind).toBe("message");
        if (item?.kind === "message") {
          expect(item.content).toBeUndefined();
          expect(item.attachments).toMatchObject([{ name: "image.png", kind: "image" }]);
        }
        return undefined;
      },
    }),
  );
});

test("the server renders a quiet status already limited, and the answer whole", () => {
  const read = (id: string, status: "running" | "completed" = "completed"): AiTurnBlock => ({
    id,
    kind: "tool",
    callId: id,
    name: "read_file",
    args: { path: "/notes.json" },
    status,
    result: status === "completed" ? "{}" : undefined,
  });
  const text: AiTurnBlock = { id: "text-1", kind: "text", text: "The check passed.\n\nThen I compare the notes with the orders." };
  // A reload while a step runs after the text: the status is limited before the browser measures anything.
  const live = renderSegment([read("tool-1"), text, read("tool-2", "running")], { phase: "running" });
  expect(live).toMatch(/class="ai-turn__text ai-turn__text--status"[^>]*><div class="ai-turn-clamp" data-clamp=""/);
  // Finished, the same text is the answer: no limit.
  const done = renderSegment([read("tool-1"), text, read("tool-2")]);
  expect(done).toContain('class="ai-turn-clamp"');
  expect(done).not.toContain("data-clamp");
});
