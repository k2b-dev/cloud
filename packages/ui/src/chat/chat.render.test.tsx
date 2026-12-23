import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-chat-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const publicUi = await import("../index");
const { Chat, formatChatTokens, LocaleProvider } = publicUi;

describe("@k2b/ui portable chat family", () => {
  test("keeps application submit controls beside either Send or Stop", () => {
    for (const state of ["idle", "running"] as const) {
      const html = renderToString(() =>
        createComponent(Chat.Composer, {
          value: "",
          onValueChange: () => undefined,
          onSubmit: () => undefined,
          onStop: () => undefined,
          state,
          footerTools: "left-tools",
          submitTools: "submit-tools",
        }),
      );
      expect(html.indexOf("left-tools")).toBeLessThan(html.indexOf("k2b-chat-composer__submit"));
      expect(html.indexOf("submit-tools")).toBeGreaterThan(html.indexOf("k2b-chat-composer__submit"));
      expect(html.indexOf("submit-tools")).toBeLessThan(
        html.indexOf(state === "running" ? "k2b-chat-composer__stop" : "k2b-chat-composer__send"),
      );
    }
  });

  test("exposes one compound chat API without legacy runtime exports", () => {
    expect(Object.keys(Chat)).toEqual([
      "Tasks",
      "TaskList",
      "Timeline",
      "Chapters",
      "Message",
      "Activity",
      "Composer",
      "ContextUsage",
      "ContextPopup",
      "ContextPanel",
      "Decision",
      "Outcome",
    ]);
    for (const legacyExport of ["ChatTimeline", "ChatMessage", "ChatActivity", "ChatComposer", "ChatContextUsage"]) {
      expect(legacyExport in publicUi).toBe(false);
    }
  });

  test("context popup defaults to the context trigger and shares its panel with application details", () => {
    const popup = (extra: { class?: string }) =>
      renderToString(() =>
        createComponent(Chat.ContextPopup, {
          "aria-label": "Usage: 35%",
          ...extra,
          get content() {
            return createComponent(Chat.ContextPanel, { title: "Usage", children: "rows" });
          },
          children: "ring",
        }),
      );
    const html = popup({});
    expect(html).toMatch(/<button type="button"[^>]* class="k2b-chat-context ?"/);
    expect(html).toContain('<div class="k2b-chat-context__tooltip"><strong>Usage</strong>rows</div>');
    expect(popup({ class: "own" })).toMatch(/<button type="button"[^>]* class="own ?"/);
  });

  test("renders controlled composition, commands, attachments, models, and runtime actions", () => {
    const html = renderToString(() =>
      createComponent(Chat.Composer, {
        value: "/",
        onValueChange: () => undefined,
        onSubmit: () => undefined,
        onStop: () => undefined,
        state: "running",
        attachments: [
          {
            id: "brief",
            name: "brief.pdf",
            size: 12_000,
            kind: "file",
            href: "/files/brief",
            action: { id: "show", label: "Show in text field", icon: "ti ti-text-plus", onSelect: () => undefined },
          },
        ],
        onAttachmentsChange: () => undefined,
        fileSelection: { onSelect: () => undefined },
        models: [
          {
            id: "fast",
            label: "Fast model",
            description: "Low latency",
            image: "https://example.test/provider.svg",
          },
        ],
        selectedModelId: "fast",
        onModelChange: () => undefined,
        commands: [
          {
            name: "clear",
            description: "Clear the conversation",
            action: () => undefined,
          },
        ],
        contextUsage: {
          usage: { input: 1_000, output: 200 },
          contextWindow: 8_000,
        },
      }),
    );

    expect(html).toContain('role="group"');
    expect(html).not.toContain("/clear");
    expect(html).toContain("brief.pdf");
    expect(html).toContain('href="/files/brief"');
    expect(html).not.toContain("12 KB");
    expect(html).toContain("Fast model");
    expect(html).toContain('src="https://example.test/provider.svg"');
    expect(html).toContain('aria-label="Steer response"');
    expect(html).toContain("15%");
    expect(html).toContain('aria-label="Add to chat"');
    expect(html).toContain('aria-label="Remove brief.pdf"');
    expect(html).toContain('aria-label="Attachments" tabindex="0"');
    expect(html).toContain("Show in text field");
    expect(html).toContain("ti ti-text-plus");
    expect(html).not.toContain('role="listbox"');
    expect(html).toContain('role="menuitemradio"');
    expect(html).toContain("k2b-dropdown__copy");
  });

  test("keeps slash drafts closed during SSR until the user positions the caret", () => {
    const commands = [
      {
        name: "clear",
        description: "Clear the conversation",
        action: () => undefined,
      },
    ];
    const withCommands = renderToString(() =>
      createComponent(Chat.Composer, {
        value: "/cl",
        onValueChange: () => undefined,
        onSubmit: () => undefined,
        commands,
      }),
    );
    const withoutCommands = renderToString(() =>
      createComponent(Chat.Composer, {
        value: "hello",
        onValueChange: () => undefined,
        onSubmit: () => undefined,
        commands,
      }),
    );

    expect(withCommands).not.toContain('role="listbox"');
    expect(withCommands).not.toContain('role="combobox"');
    expect(withCommands).not.toContain("aria-expanded");
    expect(withCommands).not.toContain("aria-activedescendant");

    expect(withoutCommands).not.toContain('role="listbox"');
    expect(withoutCommands).not.toContain('role="combobox"');
    expect(withoutCommands).not.toContain("aria-expanded");
    expect(withoutCommands).not.toContain("aria-activedescendant");
  });

  test("an uploading attachment shows a ring and its percentage; a failed one offers its retry in the danger tone", () => {
    const html = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(Chat.Composer, {
            value: "",
            onValueChange: () => undefined,
            onSubmit: () => undefined,
            attachments: [
              {
                id: "label",
                name: "Etikett.jpg",
                kind: "image",
                progress: 64,
                action: { id: "never", label: "Never shown", onSelect: () => undefined },
              },
              {
                id: "note",
                name: "Lieferschein.pdf",
                kind: "file",
                action: {
                  id: "retry",
                  label: "Erneut hochladen",
                  icon: "ti ti-alert-circle",
                  variant: "danger",
                  onSelect: () => undefined,
                },
              },
              {
                id: "wait",
                name: "Foto.jpg",
                kind: "image",
                action: { id: "wait", label: "Wartet auf Netz", icon: "ti ti-wifi-off", disabled: true, onSelect: () => undefined },
              },
            ],
            onAttachmentsChange: () => undefined,
          });
        },
      }),
    );
    expect(html).toContain('class="k2b-chat-composer__attachment-action k2b-chat-composer__attachment-progress"');
    expect(html).toContain('aria-label="Etikett.jpg wird hochgeladen"');
    expect(html).toContain("64\u00a0%");
    expect(html).not.toContain("Never shown");
    expect(html).toMatch(/data-tone="danger"[^>]*>.*Erneut hochladen/);
    expect(html).toMatch(/data-waiting=""[^>]*disabled[^>]*>.*Wartet auf Netz/);
  });

  test("labels the composer and disables submission without a draft or attachments", () => {
    const html = renderToString(() =>
      createComponent(Chat.Composer, {
        value: "",
        onValueChange: () => undefined,
        onSubmit: () => undefined,
        label: "Support composer",
        inputLabel: "Support message",
        error: "Model unavailable",
      }),
    );

    expect(html).toContain('aria-label="Support composer"');
    expect(html).toContain('aria-label="Support message"');
    expect(html).toContain('role="alert"');
    expect(html).toContain("Model unavailable");
    expect(html).toMatch(/class="k2b-chat-composer__send ?"[^>]*disabled/);
  });

  test("shows only stop while a response is running without a new draft", () => {
    const html = renderToString(() =>
      createComponent(Chat.Composer, {
        value: "",
        onValueChange: () => undefined,
        onSubmit: () => undefined,
        onStop: () => undefined,
        state: "running",
      }),
    );

    expect(html).toContain('aria-label="Stop response"');
    expect(html).toContain('class="ti ti-player-stop"');
    expect(html).not.toContain('aria-label="Send message"');
    expect(html).not.toContain('aria-label="Steer response"');
  });

  test("the conversation composer has one key at the field's end: dictation while empty, Send with text", () => {
    const composer = (value: string) =>
      renderToString(() =>
        createComponent(LocaleProvider, {
          locale: "en",
          get children() {
            return createComponent(Chat.Composer, {
              variant: "conversation",
              value,
              onValueChange: () => undefined,
              onSubmit: () => undefined,
              dictation: { source: { start: () => ({}) as never, devices: async () => [] } },
            });
          },
        }),
      );
    const tools = (html: string) => html.slice(html.indexOf('class="k2b-chat-composer__field-tools"'));
    expect(tools(composer(""))).toContain('aria-label="Dictate"');
    expect(tools(composer(""))).not.toContain("k2b-chat-composer__send");
    expect(tools(composer("Hello"))).toContain('class="k2b-chat-composer__send');
    expect(tools(composer("Hello"))).not.toContain('aria-label="Dictate"');
  });

  test("renders the conversation composer with its hint line, formatting, emoji and microphone in English and German", () => {
    const conversation = (locale: "en" | "de", dictation: "listening" | "refined" | null) =>
      renderToString(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(Chat.Composer, {
              variant: "conversation",
              value: "",
              onValueChange: () => undefined,
              onSubmit: () => undefined,
              formatting: true,
              emoji: { onOpen: () => undefined },
              microphone: { onDictate: () => undefined, onVoiceMessage: () => undefined, dictation, onRestoreOriginal: () => undefined },
            });
          },
        }),
      );
    const idle = conversation("en", null);
    expect(idle).toContain('data-variant="conversation"');
    // The hint line keeps its place while it is empty.
    expect(idle).toMatch(
      /<div class="k2b-chat-composer__hint" aria-live="polite"><span class="k2b-chat-composer__hint-text"><\/span><\/div>/,
    );
    expect(idle).toContain('enterkeyhint="enter"');
    expect(idle).toContain('placeholder="Write a message"');
    expect(idle).toContain('class="k2b-chat-composer__measure"');
    // Formatting and emoji wait behind "+": the field keeps one key at its end.
    expect(idle).not.toContain('aria-label="Formatting"');
    expect(idle).not.toContain('aria-label="Insert emoji"');
    expect(idle).toContain('aria-label="Add to chat"');
    expect(idle).toContain('aria-label="Dictate"');
    expect(idle).toContain('aria-label="Microphone options"');
    expect(idle).not.toContain('k2b-chat-composer__format"');
    // One row: "+" and the field, with Send as the field's key at its end, and no footer.
    expect(idle).toMatch(
      /class="k2b-chat-composer__row"[\s\S]*class="k2b-chat-composer__field"[\s\S]*class="k2b-chat-composer__field-tools"[\s\S]*class="k2b-chat-composer__send /,
    );
    expect(idle).not.toContain("<footer");
    expect(idle).toContain("ti ti-send");

    const listening = conversation("de", "listening");
    expect(listening).toContain("Diktat läuft …");
    expect(listening).toMatch(/aria-pressed="true" aria-label="Diktieren"/);
    expect(listening).toContain('placeholder="Nachricht schreiben"');
    const refined = conversation("de", "refined");
    expect(refined).toContain("Text verfeinert");
    expect(refined).toContain("Original wiederherstellen");

    // The assistant prompt keeps its markup: no variant, hint line, measuring copy, or key hint.
    const assistant = renderToString(() =>
      createComponent(Chat.Composer, { value: "", onValueChange: () => undefined, onSubmit: () => undefined }),
    );
    for (const absent of ["data-variant", "k2b-chat-composer__hint", "k2b-chat-composer__measure", "enterkeyhint"]) {
      expect(assistant).not.toContain(absent);
    }
  });

  test("lets applications queue drafts during a running response without changing the compatibility default", () => {
    const queued = renderToString(() =>
      createComponent(Chat.Composer, {
        value: "Next question",
        onValueChange: () => undefined,
        onSubmit: () => undefined,
        onStop: () => undefined,
        state: "running",
        runningSubmitIntent: "queue",
      }),
    );
    const steered = renderToString(() =>
      createComponent(Chat.Composer, {
        value: "Change direction",
        onValueChange: () => undefined,
        onSubmit: () => undefined,
        state: "running",
      }),
    );

    expect(queued).toContain('aria-label="Queue message"');
    expect(queued).not.toContain('aria-label="Steer response"');
    expect(steered).toContain('aria-label="Steer response"');
  });

  test("renders semantic messages and expandable activity", () => {
    const message = renderToString(() =>
      createComponent(Chat.Message, {
        role: "assistant",
        status: "streaming",
        createdAt: "2026-07-28T12:00:00.000Z",
        children: "Working on it",
        actions: [
          { id: "helpful", label: "Helpful", icon: "ti ti-thumb-up", pressed: true, onSelect: () => undefined },
          { id: "retry", label: "Retry", icon: "ti ti-refresh", onSelect: () => undefined },
        ],
      }),
    );
    const activity = renderToString(() =>
      createComponent(Chat.Activity, {
        label: "Looked up documentation",
        description: "2 sources",
        leading: "Source icon",
        accent: "#0f766e",
        defaultOpen: true,
        bodyInset: false,
        children: "Source details",
      }),
    );
    const controlledClosed = renderToString(() =>
      createComponent(Chat.Activity, {
        label: "Controlled disclosure",
        defaultOpen: true,
        open: false,
        children: "Controlled details",
      }),
    );

    expect(message).toContain('data-role="assistant"');
    expect(message).toContain('aria-busy="true"');
    expect(message).toContain('aria-label="Generating"');
    expect(message).toContain("k2b-chat-progress-dots");
    expect(message.match(/k2b-chat-progress-dots[^]*?<span><\/span><span><\/span><span><\/span>/)).not.toBeNull();
    expect(message).not.toContain(">Generating<");
    expect(message).not.toContain("ti ti-loader-2");
    expect(message).toContain("Retry");
    expect(message).toContain('aria-label="Helpful"');
    expect(message).toContain('aria-pressed="true"');
    expect(activity).toContain("<details");
    expect(activity).toContain("open");
    expect(activity).toContain("Source details");
    expect(activity).toContain("Source icon");
    expect(activity).toContain('data-accent="true"');
    expect(activity).toContain('data-body-inset="false"');
    expect(activity).toContain("--k2b-chat-activity-accent:#0f766e");
    expect(controlledClosed).toContain("<details");
    expect(controlledClosed).not.toMatch(/<details\b[^>]*\sopen(?:=""|(?=[\s>]))/);
  });

  test("names a machine-written message by its source above the bubble", () => {
    const own = renderToString(() => createComponent(Chat.Message, { role: "user", children: "My own words" }));
    const machine = renderToString(() =>
      createComponent(Chat.Message, {
        role: "user",
        source: "From automation “Morning briefing”",
        children: "Briefing for Monday",
      }),
    );

    expect(own).not.toContain("data-source");
    expect(own).not.toContain("k2b-chat-message__source");
    expect(machine).toContain("data-source");
    // The source line names the writer; it replaces "You:" for screen readers, so the message is never attributed to the person.
    expect(machine).toMatch(/<div class="k2b-chat-message__source">From automation “Morning briefing”<\/div>/);
    expect(machine).not.toContain('class="k2b-sr-only"');
    expect(machine.indexOf("k2b-chat-message__source")).toBeLessThan(machine.indexOf("k2b-chat-message__bubble"));
  });

  test("keeps visible timestamps explicit and SSR-stable", () => {
    const machineOnly = renderToString(() =>
      createComponent(Chat.Message, {
        role: "assistant",
        createdAt: "2026-07-28T12:00:00.000Z",
        children: "Machine timestamp only",
      }),
    );
    const visible = renderToString(() =>
      createComponent(Chat.Message, {
        role: "assistant",
        createdAt: "2026-07-28T12:00:00.000Z",
        timeLabel: "14:00",
        children: "Visible timestamp",
      }),
    );
    const emptyLabel = renderToString(() =>
      createComponent(Chat.Message, {
        role: "assistant",
        timeLabel: "",
        children: "No timestamp",
      }),
    );

    expect(machineOnly).not.toContain("<time");
    expect(machineOnly).not.toContain("k2b-chat-message__meta");
    expect(visible).toContain('<time datetime="2026-07-28T12:00:00.000Z">14:00</time>');
    expect(visible).toContain("k2b-chat-message__meta");
    expect(emptyLabel).not.toContain("k2b-chat-message__meta");
  });

  test("does not render an empty bubble for attachment-only messages", () => {
    const html = renderToString(() =>
      createComponent(Chat.Message, {
        role: "user",
        attachments: [{ id: "image", name: "image.png", kind: "image" }],
      }),
    );

    expect(html).toContain("k2b-chat-message__attachments");
    expect(html).toContain("User: ");
    expect(html).not.toContain("k2b-chat-message__bubble");
  });

  test("renders an attachment destination without coupling chat to an application router", () => {
    const html = renderToString(() =>
      createComponent(Chat.Message, {
        role: "user",
        attachments: [{ id: "draft", name: "Quarterly update", kind: "resource", href: "/app/mail/drafts/D4F7K2" }],
      }),
    );

    expect(html).toContain('href="/app/mail/drafts/D4F7K2"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('aria-label="Open Quarterly update in a new tab"');
    expect(html).toContain("ti ti-link");
    expect(html).toContain("Quarterly update");
  });

  test("renders a generic timeline without application protocols", () => {
    const html = renderToString(() =>
      createComponent(Chat.Timeline, {
        label: "Support conversation",
        items: [
          { kind: "message", id: "one", role: "user", content: "Hello" },
          {
            kind: "activity",
            id: "two",
            label: "Searching",
            description: "Documentation",
            tone: "ai",
            accent: "#2563eb",
            leading: "Documentation icon",
            busy: true,
          },
          {
            kind: "message",
            id: "three",
            role: "assistant",
            content: "How can I help?",
          },
        ],
      }),
    );

    expect(html).toMatch(/data-initializing(?:="")?\s/);
    expect(html.indexOf("Hello")).toBeLessThan(html.indexOf("How can I help?"));
    expect(html).toContain('aria-label="Support conversation"');
    expect(html).toContain('role="log"');
    expect(html).toContain("Hello");
    expect(html).toContain("Searching");
    expect(html).toContain("Documentation icon");
    expect(html).toContain("--k2b-chat-activity-accent:#2563eb");
    expect(html).toContain('data-busy="true"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("k2b-chat-progress-dots");
    expect(html).toContain("How can I help?");
    expect(html).not.toContain("AiStoredMessage");
  });

  test("renders application navigation outside the conversation live region", () => {
    const html = renderToString(() =>
      createComponent(Chat.Timeline, {
        items: [{ kind: "message", id: "one", role: "user", content: "Hello" }],
        navigation: "Turn navigation",
      }),
    );

    expect(html).toContain("k2b-chat-timeline__navigation");
    expect(html.indexOf("Turn navigation")).toBeLessThan(html.indexOf('role="log"'));
  });

  test("renders the empty state and formats compact token values", () => {
    const html = renderToString(() =>
      createComponent(Chat.Timeline, {
        items: [],
        emptyTitle: "Ask the workspace",
        emptyDescription: "Messages stay in this project.",
      }),
    );

    expect(html).toContain("Ask the workspace");
    expect(html).toContain("Messages stay in this project.");
    expect(formatChatTokens(1_250)).toBe("1.3k");
    expect(formatChatTokens(2_500_000)).toBe("2.5M");
  });

  test("keeps the context trigger honest when no usage was reported", () => {
    const withoutUsage = renderToString(() => createComponent(Chat.ContextUsage, { contextWindow: 128_000 }));
    const withUsage = renderToString(() =>
      createComponent(Chat.ContextUsage, {
        usage: { input: 120_000, output: 4_000 },
        contextWindow: 128_000,
      }),
    );

    expect(withoutUsage).toContain('aria-label="Usage: Context usage unavailable, 128,000 token context window"');
    // Without a share the ring stays an empty grey circle and shows no number.
    expect(withoutUsage).toContain('stroke-dasharray="0 100"');
    expect(withoutUsage).not.toContain("k2b-chat-usage__number");
    expect(withoutUsage).not.toContain("Remaining");
    expect(withoutUsage).not.toContain('data-warning="true"');
    expect(withUsage).toContain('data-warning="true"');
    expect(withUsage).toContain('aria-label="Usage: context 97% full"');
    expect(withUsage).toContain('<span class="k2b-chat-usage__number">97%</span>');
  });

  test("omits context usage from the composer until context pressure is known", () => {
    const unavailable = renderToString(() =>
      createComponent(Chat.Composer, {
        value: "",
        onValueChange: () => undefined,
        onSubmit: () => undefined,
        contextUsage: { contextWindow: 128_000 },
      }),
    );
    const available = renderToString(() =>
      createComponent(Chat.Composer, {
        value: "",
        onValueChange: () => undefined,
        onSubmit: () => undefined,
        contextUsage: { usage: { total: 0 }, contextWindow: 128_000 },
      }),
    );

    expect(unavailable).not.toContain("k2b-chat-context");
    expect(available).toContain("k2b-chat-context");
    expect(available).toContain("0%");
  });

  test("normalizes explicit zero and invalid context usage without leaking non-finite values", () => {
    const zero = renderToString(() =>
      createComponent(Chat.ContextUsage, {
        usage: { input: 0, output: 0, total: 0 },
        contextWindow: 8_000,
      }),
    );
    const invalid = renderToString(() =>
      createComponent(Chat.ContextUsage, {
        usage: { input: Number.NaN, output: Number.POSITIVE_INFINITY, total: -1 },
        contextWindow: 8_000,
      }),
    );

    expect(zero).toContain('aria-label="Usage: context 0% full"');
    expect(zero).toContain("<dt>Input</dt><dd>0</dd>");
    expect(zero).toContain("8,000");
    expect(invalid).toContain("Context usage unavailable, 8,000 token context window");
    // The popup's own tabindex="-1" is not a usage value.
    expect(invalid.replaceAll('tabindex="-1"', "")).not.toMatch(/NaN|Infinity|-1/);
  });

  test("groups numbers in the render locale and lets the host override them", () => {
    const german = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(Chat.ContextUsage, { usage: { input: 1_200, output: 60 }, contextWindow: 128_000 });
        },
      }),
    );
    expect(german).toContain('aria-label="Verbrauch: Kontext 1\u00a0% voll"');
    expect(german).toContain("<dd>1.200</dd>");
    expect(german).toContain("128.000");
    expect(german).not.toContain("128,000");

    const localized = renderToString(() =>
      createComponent(Chat.ContextUsage, {
        usage: { total: 1_250 },
        contextWindow: 8_000,
        formatNumber: (value: number) => `n:${value}`,
      }),
    );

    expect(formatChatTokens(999)).toBe("999");
    expect(localized).toContain("<dt>In use</dt><dd>n:1250</dd>");
    expect(localized).toContain("n:8000");
  });

  test("offers a keyboard reachable history control only while more history exists", () => {
    const items = [
      {
        kind: "message" as const,
        id: "one",
        role: "user" as const,
        content: "Hello",
      },
    ];
    const withHistory = renderToString(() =>
      createComponent(Chat.Timeline, {
        items,
        hasMore: true,
        onLoadOlder: () => undefined,
      }),
    );
    const loadingHistory = renderToString(() =>
      createComponent(Chat.Timeline, {
        items,
        hasMore: true,
        loadingOlder: true,
        onLoadOlder: () => undefined,
      }),
    );
    const exhausted = renderToString(() =>
      createComponent(Chat.Timeline, {
        items,
        hasMore: false,
        onLoadOlder: () => undefined,
      }),
    );
    const uncontrolled = renderToString(() => createComponent(Chat.Timeline, { items }));

    expect(withHistory).toContain("Load older messages");
    expect(withHistory).toContain('class="k2b-chat-timeline__viewport"');
    expect(withHistory).toContain('role="region"');
    expect(withHistory).toContain('aria-label="Conversation messages"');
    expect(withHistory).toContain('tabindex="0"');
    expect(loadingHistory).toContain("Loading older messages");
    expect(loadingHistory).not.toContain("Load older messages");
    expect(exhausted).not.toContain("Load older messages");
    expect(uncontrolled).not.toContain("Load older messages");
    expect(uncontrolled).not.toContain("k2b-chat-timeline__history");
  });

  test("keeps history controls out of the conversation live region announcements", () => {
    const html = renderToString(() =>
      createComponent(Chat.Timeline, {
        items: [
          {
            kind: "message" as const,
            id: "one",
            role: "user" as const,
            content: "Hi",
          },
        ],
        hasMore: true,
        onLoadOlder: () => undefined,
      }),
    );

    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-live="off"');
    expect(html.indexOf('aria-live="polite"')).toBeLessThan(html.indexOf('aria-live="off"'));
  });

  test("keeps the chat family free of application protocol vocabulary", async () => {
    const sources = [
      "ChatComposer.tsx",
      "ChatPrimitives.tsx",
      "ChatRoot.tsx",
      "ChatTimeline.tsx",
      "chat-behavior.ts",
      "index.ts",
      "types.ts",
    ];
    const forbidden = /\b(session|approval|permission|persistence|persisted|AiStoredMessage|AiActiveTurn|useNavigate)\b/i;

    for (const file of sources) {
      const source = await Bun.file(resolve(import.meta.dir, file)).text();
      expect(source, file).not.toMatch(forbidden);
      expect(source, file).not.toMatch(/from\s+"(?:@k2b\/cloud|.*\/cloud\/)/);
      for (const match of source.matchAll(/from\s+"(\.[^"]+)"/g)) {
        expect(match[1], `${file} imports ${match[1]}`).not.toContain("../../");
      }
    }
  });

  test("routes pasted files through the generic file seam and leaves other paste policy to the host", async () => {
    const source = await Bun.file(resolve(import.meta.dir, "ChatComposer.tsx")).text();

    expect(source).toContain("clipboardData?.files.length");
    expect(source).toContain("void runFiles(clipboardData.files)");
    expect(source).toContain("props.onPaste?.(event)");
    expect(source).toContain("props.value;");
    expect(source).toContain("queueMicrotask(autoResize)");
    expect(source).not.toContain("CloudResource");
  });

  test("does not retain the superseded experimental ai surface", async () => {
    const manifest = await Bun.file(resolve(import.meta.dir, "../../package.json")).json();
    const barrel = await Bun.file(resolve(import.meta.dir, "../index.ts")).text();
    const aiRoot = resolve(import.meta.dir, "../ai");

    expect(!existsSync(aiRoot) || readdirSync(aiRoot).length === 0).toBe(true);
    expect(manifest.files).not.toContain("!src/ai/**");
    expect(barrel).not.toContain('"./ai"');
  });

  test("focuses the composer as one surface with the shared field edge", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles/index.css"), "utf8");
    const attachmentActionRule = css.match(/\.k2b-ui \.k2b-chat-composer__attachment-action \{([^}]+)\}/)?.[1] ?? "";
    const attachmentIconRule = css.match(
      /\.k2b-ui \.k2b-chat-composer__attachment > i,([\s\S]+?)\.k2b-ui \.k2b-chat-message__attachment > i \{([^}]+)\}/,
    );

    expect(css).toContain("--k2b-ai-accent:");
    // The browser contract in chat/chat-composer-edge.browser.test.ts measures the edge in every state.
    expect(css).toContain('.k2b-ui .k2b-chat-composer:not([data-variant="conversation"]):focus-within {');
    expect(css).toContain("border-radius: calc(var(--k2b-radius-surface) + 0.25rem);");
    expect(css).not.toMatch(/\.k2b-chat-composer[^{]*\{[^}]*var\(--k2b-shadow-surface\)/);
    expect(css).toContain("max-height: 19.3125rem;");
    expect(css).toContain("overflow-x: auto;");
    expect(css).toContain("flex-wrap: nowrap;");
    expect(css).toContain("grid-row: 1 / 3;");
    expect(attachmentActionRule).toContain("text-decoration: none;");
    expect(attachmentIconRule?.[1]).toContain(".k2b-chat-composer__attachment-identity > i");
    expect(attachmentIconRule?.[2]).toContain("display: inline-flex;");
    expect(attachmentIconRule?.[2]).toContain("font-size: 1rem;");
    expect(css).not.toContain("--k2b-ai-focus-ring");
    expect(css).not.toContain(".k2b-ui .k2b-chat-composer textarea:focus-visible");
  });

  test("stops a running answer in the AI colour like send, outside the conversation composer", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles/index.css"), "utf8");
    const stopRule =
      css.match(/\.k2b-ui \.k2b-chat-composer:not\(\[data-variant="conversation"\]\) \.k2b-chat-composer__stop \{([^}]+)\}/)?.[1] ?? "";
    const stopHover =
      css.match(
        /\.k2b-ui \.k2b-chat-composer:not\(\[data-variant="conversation"\]\) \.k2b-chat-composer__stop:hover:not\(:disabled\) \{([^}]+)\}/,
      )?.[1] ?? "";

    // Composer v3: send and stop are plum, at the same place; stopping is not a destructive action.
    expect(stopRule).toContain("color: var(--k2b-ai-accent);");
    expect(stopHover).toContain("color: var(--k2b-ai-accent-hover);");
    expect(stopHover).toContain("background: var(--k2b-hover);");
  });

  test("uses the standard 14px chat body size for composer input", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles/index.css"), "utf8");
    const textareaRule = css.match(/\.k2b-ui \.k2b-chat-composer__input textarea \{([^}]+)\}/)?.[1] ?? "";

    expect(textareaRule).toContain("font-size: 0.875rem");
    expect(textareaRule).not.toContain("font-size: 0.8125rem");
  });

  test("renders the minimal shared streaming indicator", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles/index.css"), "utf8");
    const dotsRule = css.match(/\.k2b-ui \.k2b-chat-progress-dots > span \{([^}]+)\}/)?.[1] ?? "";
    const assistantMessageRule = css.match(/\.k2b-ui \.k2b-chat-message\[data-role="assistant"\] \{([^}]+)\}/)?.[1] ?? "";
    const activityRule = css.match(/\.k2b-ui \.k2b-chat-activity \{([^}]+)\}/)?.[1] ?? "";

    expect(assistantMessageRule).toContain("width: 100%;");
    expect(activityRule).toContain("min-width: 0;");
    expect(activityRule).toContain("width: 100%;");
    expect(activityRule).toContain("max-width: 100%;");
    expect(dotsRule).toContain("width: 0.3rem;");
    expect(dotsRule).toContain("height: 0.3rem;");
    expect(dotsRule).toContain("animation: k2b-chat-dot-pulse 1s ease-in-out infinite;");
    expect(css).toContain("@keyframes k2b-chat-dot-pulse");
    expect(css).toContain(".k2b-ui .k2b-chat-message__status--streaming");
  });

  test("uses a text-color shimmer instead of a color pulse for busy activities", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles/index.css"), "utf8");

    expect(css).toContain(
      '.k2b-chat-activity[data-busy="true"]:not([data-tone="success"]):not([data-tone="warning"]):not([data-tone="danger"])',
    );
    expect(css).toContain("background-clip: text;");
    expect(css).toMatch(/animation: k2b-chat-activity-shimmer [\d.]+s linear infinite;/);
    expect(css).toContain("@keyframes k2b-chat-activity-shimmer");
    expect(css).not.toContain("k2b-chat-activity-accent-sweep");
    expect(css).toContain("color: var(--k2b-chat-activity-busy-color);");
    expect(css).toContain("background-image: none;");
  });

  test("keeps semantic activity tones stronger than an optional identity accent", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles/index.css"), "utf8");

    expect(css).toContain(
      '.k2b-chat-activity[data-accent="true"]:not([data-tone="success"]):not([data-tone="warning"]):not([data-tone="danger"])',
    );
    expect(css).toContain("var(--k2b-chat-activity-accent) 78%, black");
    expect(css).toContain("var(--k2b-chat-activity-accent) 58%, white");
    expect(css).toContain('.k2b-chat-activity[data-body-inset="false"] > .k2b-chat-activity__body');
  });

  test("leaves spacing after expanded activity bodies to their parent layout", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles/index.css"), "utf8");
    const bodyRule = css.match(/\.k2b-ui \.k2b-chat-activity__body \{([^}]+)\}/)?.[1] ?? "";

    expect(bodyRule).toContain("padding: 0.375rem 0 0;");
    expect(bodyRule).not.toContain("padding: 0.375rem 0 0.625rem;");
  });
});

test("footer override preserves the editor and replaces standard actions", () => {
  const html = renderToString(() =>
    createComponent(Chat.Composer, {
      value: "Keep this draft",
      onValueChange: () => undefined,
      onSubmit: () => undefined,
      footerContent: "recording-controls",
      footerTools: "standard-tools",
    }),
  );
  expect(html).toContain("Keep this draft");
  expect(html).toContain("recording-controls");
  expect(html).not.toContain("standard-tools");
  expect(html).not.toContain("k2b-chat-composer__send");
});

test("one usage ring holds the context and application sections and shows the higher share", () => {
  const budget = (percent: number | null, extra: Record<string, unknown> = {}) => ({
    id: "budget",
    title: "Your budget",
    percent,
    value: percent === null ? "Not available" : `${percent}% used`,
    summary: `budget ${percent ?? "not available"}`,
    content: createComponent(() => "Resets Monday", {}),
    ...extra,
  });
  const render = (props: Record<string, unknown>) =>
    renderToString(() => createComponent(Chat.ContextUsage, { usage: { total: 20_000 }, contextWindow: 100_000, ...props }));
  const trigger = (html: string) => html.slice(html.indexOf("<button"), html.indexOf("</button>"));

  // Context 20 %, budget 34 %: one ring, the higher share, both parts in the label and in the details, context first.
  const rest = render({ sections: [budget(34)] });
  expect(rest.match(/<button[^>]*k2b-chat-usage__trigger/g)).toHaveLength(1);
  expect(trigger(rest)).toContain('aria-label="Usage: context 20% full, budget 34"');
  expect(trigger(rest)).toContain('stroke-dasharray="34 100"');
  expect(trigger(rest)).not.toContain("k2b-chat-usage__number");
  expect(rest).toContain('<section class="k2b-chat-usage__part" data-section="budget">');
  expect(rest).toContain("<h4>Your budget</h4>");
  expect(rest).toContain("Resets Monday");
  expect(rest.indexOf("<h4>This chat</h4>")).toBeLessThan(rest.indexOf("<h4>Your budget</h4>"));

  // A section warns from 80 % by default, or from its own `warnAt`; the trigger then shows the number.
  const warn = render({ sections: [budget(86)] });
  expect(trigger(warn)).toContain('data-warning="true"');
  expect(trigger(warn)).toContain('<span class="k2b-chat-usage__number">86%</span>');
  expect(warn).toContain('<span class="k2b-chat-usage__value" data-warning="true">86% used</span>');
  expect(trigger(render({ sections: [budget(79)] }))).not.toContain('data-warning="true"');
  expect(trigger(render({ sections: [budget(60, { warnAt: 50 })] }))).toContain('data-warning="true"');

  // The context warns from 85 %, even when the section's share is lower; the ring follows the higher share.
  const full = render({ usage: { total: 85_000 }, sections: [budget(10)] });
  expect(trigger(full)).toContain('<span class="k2b-chat-usage__number">85%</span>');
  expect(trigger(render({ usage: { total: 84_000 } }))).not.toContain('data-warning="true"');

  // Without context to report, only the sections show; a section without a share keeps the grey circle.
  const only = render({ context: false, sections: [budget(null)] });
  expect(only).not.toContain("This chat");
  expect(trigger(only)).toContain('aria-label="Usage: budget not available"');
  expect(trigger(only)).toContain('stroke-dasharray="0 100"');
});

test("the context action is an icon whose tooltip says why it is off", () => {
  const action = { id: "compact", label: "Summarize now", icon: "ti ti-arrows-diagonal-minimize-2", onSelect: () => {} };
  const render = (extra: Record<string, unknown>) =>
    renderToString(() =>
      createComponent(Chat.ContextUsage, { usage: { total: 72_000 }, contextWindow: 100_000, action: { ...action, ...extra } }),
    );
  const ready = render({});
  expect(ready).toContain('aria-label="Summarize now"');
  expect(ready).toContain("ti ti-arrows-diagonal-minimize-2");
  expect(ready).not.toContain("aria-disabled");
  expect(ready).toMatch(/role="tooltip"[^>]*>Summarize now</);
  const running = render({ disabled: true, disabledReason: "While an answer runs, the chat cannot be summarized." });
  // It stays focusable so the reason can be read; the label still names the action.
  expect(running).toContain('aria-disabled="true"');
  expect(running).toContain('aria-label="Summarize now"');
  expect(running).toMatch(/role="tooltip"[^>]*>While an answer runs, the chat cannot be summarized.</);
  expect(running).not.toMatch(/<button[^>]*k2b-chat-usage__action[^>]* disabled/);
});

test("the composer puts the usage ring right after + and the context actions after it", () => {
  const html = renderToString(() =>
    createComponent(Chat.Composer, {
      value: "",
      onValueChange: () => {},
      onSubmit: () => {},
      menuActions: [{ id: "new", label: "New chat", onSelect: () => {} }],
      contextUsage: { usage: { total: 1_000 }, contextWindow: 100_000 },
      contextSections: [{ id: "budget", title: "Your budget", percent: 30, summary: "budget 30%" }],
      contextActions: [{ id: "tasks", label: "Show tasks", icon: "ti ti-list-check", onSelect: () => {} }],
    }),
  );
  const tools = html.slice(html.indexOf("k2b-chat-composer__tools"), html.indexOf("k2b-chat-composer__submit"));
  expect(tools).toContain("k2b-chat-usage");
  expect(tools.indexOf("ti ti-plus")).toBeLessThan(tools.indexOf("k2b-chat-usage"));
  expect(tools.indexOf("k2b-chat-usage")).toBeLessThan(tools.indexOf('aria-label="Show tasks"'));
  // A section alone keeps the ring before the chat reports context.
  const budgetOnly = renderToString(() =>
    createComponent(Chat.Composer, {
      value: "",
      onValueChange: () => {},
      onSubmit: () => {},
      contextSections: [{ id: "budget", title: "Your budget", percent: 30, summary: "budget 30%" }],
    }),
  );
  expect(budgetOnly).toContain("k2b-chat-usage__trigger");
  expect(budgetOnly).not.toContain("This chat");
});

test("keeps context actions available without usage and out of the Plus menu", () => {
  const html = renderToString(() =>
    createComponent(Chat.Composer, {
      value: "",
      onValueChange: () => {},
      onSubmit: () => {},
      contextPopupAction: { id: "compact", label: "Compact context", onSelect: () => {} },
    }),
  );
  expect(html).toContain('role="dialog"');
  expect(html).toContain("Compact context");
  expect(html).toContain('aria-expanded="false"');
  // Context usage opens a dialog, not a hint; the only tooltip names the send button.
  // The action is an icon whose tooltip names it.
  expect([...html.matchAll(/role="tooltip"[^>]*>([^<]*)</g)].map((match) => match[1])).toEqual(["Compact context", "Send message"]);
});

test("working plan names each status in words and keeps folded rows out of reach", () => {
  const items = [
    { id: "done", content: "Read inputs", status: "completed" as const },
    { id: "active", content: "Verify", status: "in_progress" as const },
    { id: "removed", content: "Export", status: "cancelled" as const },
  ];
  const statusLabels = { pending: "Pending", in_progress: "Current step", completed: "Completed", cancelled: "Cancelled" };
  const html = (open: boolean) =>
    renderToString(() =>
      createComponent(Chat.Tasks, { items, label: "Tasks", progressLabel: "1 of 2", open, onOpenChange: () => {}, statusLabels }),
    );
  const opened = html(true);
  expect(opened).toContain('aria-expanded="true"');
  expect(opened).toContain('data-open="true"');
  expect(opened).toContain("1 of 2");
  expect(opened).toContain('data-status="cancelled"');
  expect(opened).toContain('<span class="k2b-sr-only">Current step</span>');
  // Half of the two counted steps are done; the cancelled one does not count.
  expect(opened).toContain("--k2b-chat-tasks-progress:50%");
  // The highlight is measured in the browser; the server marks the current row instead.
  expect(opened).not.toContain("k2b-chat-tasks__glide");
  const folded = html(false);
  expect(folded).toContain('aria-expanded="false"');
  expect(folded).toMatch(/class="k2b-chat-tasks__fold"[^>]*inert/);
  expect(folded).not.toContain("Running");
});

test("a still task list shows the same marks without header, ring, or fold", () => {
  const html = renderToString(() =>
    createComponent(Chat.TaskList, {
      "aria-label": "Done so far",
      items: [
        { id: "a", content: "Wrote the change", status: "completed" },
        { id: "b", content: "Try the examples", status: "pending" },
      ],
      statusLabels: { pending: "Open", in_progress: "Current step", completed: "Done", cancelled: "Dropped" },
    }),
  );
  expect(html).toContain('<ol class="k2b-chat-task-list" aria-label="Done so far">');
  expect(html).toContain("ti ti-check");
  expect(html).toContain('<span class="k2b-sr-only">Open</span>');
  expect(html).not.toContain("k2b-chat-tasks__header");
  expect(html).not.toContain("data-fresh");
});

test("composer context actions expose their toggle state", () => {
  const html = renderToString(() =>
    createComponent(Chat.Composer, {
      value: "",
      onValueChange: () => {},
      onSubmit: () => {},
      contextActions: [{ id: "tasks", label: "Hide tasks", icon: "ti ti-list-check", pressed: true, onSelect: () => {} }],
    }),
  );
  expect(html).toContain('aria-label="Hide tasks"');
  expect(html).toMatch(/role="tooltip"[^>]*>Hide tasks</);
  expect(html).toContain('aria-pressed="true"');
});

test("activity toggle SSR is stable, named, and controls only its body", () => {
  const markup = (defaultOpen = false, body = true) =>
    renderToString(() =>
      createComponent(Chat.Activity, {
        get label() {
          return createComponent(Chat.Activity.Toggle, { children: "3 of 4 tasks" });
        },
        defaultOpen,
        children: body ? "Task list" : undefined,
      }),
    );
  const closed = markup();
  expect(markup()).toBe(closed);
  expect(closed).toContain('aria-expanded="false"');
  const bodyId = closed.match(/aria-controls="([^"]+)"/)?.[1];
  expect(bodyId).toBeTruthy();
  expect(closed).toMatch(new RegExp(`<div id="${bodyId}" class="k2b-chat-activity__body" hidden`));
  expect(closed).not.toMatch(/<(details|summary)\b/);
  const opened = markup(true);
  expect(opened).toContain('aria-expanded="true"');
  expect(opened.match(/<div id="[^"]+" class="k2b-chat-activity__body"[^>]*>/)?.[0]).not.toContain("hidden");
  const summary = renderToString(() => createComponent(Chat.Activity, { label: "Worked", children: "Steps" }));
  expect(summary).toContain("<details");
  expect(summary).toContain("<summary");
  const plain = markup(false, false);
  expect(plain).toContain("3 of 4 tasks");
  expect(plain).not.toContain("<button");
});

test("activity rows put meta, duration, and an ⓘ in their own columns; a row with a body keeps its chevron", () => {
  const { HoverCard } = publicUi;
  const step = renderToString(() =>
    createComponent(Chat.Activity, {
      label: "Read the file “Sales.csv”",
      icon: "ti ti-file",
      meta: "Failed",
      metaTone: "danger",
      duration: "2 s",
      durationTitle: "2 seconds",
      get end() {
        return createComponent(HoverCard.Trigger, {
          triggerClass: "k2b-chat-activity__info",
          "aria-label": "Details: Read the file “Sales.csv”",
          content: "37 rows",
          children: "i",
        });
      },
    }),
  );
  expect(step).toMatch(/class="k2b-chat-activity__meta k2b-truncate-fade" data-tone="danger"[^>]*>Failed</);
  expect(step).toMatch(/class="k2b-chat-activity__duration" title="2 seconds"[^>]*>2 s</);
  expect(step).toContain('aria-label="Details: Read the file “Sales.csv”"');
  expect(step).toContain("k2b-chat-activity__info");
  // A single step is no disclosure: only its ⓘ is a button, and the full sentence is the label's title.
  expect(step).not.toMatch(/<(details|summary)\b/);
  expect(step).not.toContain("k2b-chat-activity__chevron");
  expect(step).toContain('title="Read the file “Sales.csv”"');
  const group = renderToString(() =>
    createComponent(Chat.Activity, {
      label: "Loaded tools",
      meta: "2 steps",
      end: "ignored",
      children: "Steps",
    }),
  );
  expect(group).toContain("k2b-chat-activity__chevron");
  // A row with a body keeps its chevron in the last column; `end` stays out.
  expect(group).not.toContain("ignored");
  // A row without meta or duration renders no empty cells; the grid keeps their columns.
  const plain = renderToString(() => createComponent(Chat.Activity, { label: "Thought it over" }));
  expect(plain).not.toContain("k2b-chat-activity__meta");
  expect(plain).not.toContain("k2b-chat-activity__duration");
});
