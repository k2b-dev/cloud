import type { ChatCommand, ChatDictationState, ChatMention, ChatTask } from "@k2b/ui";
import {
  Button,
  Chat,
  ChatDecisionField,
  type ChatDecisionState,
  type ChatTimelineItem,
  CodeDisplay,
  EmojiPicker,
  HoverCard,
  IconButton,
  MessageRow,
  ProgressBar,
  ReferenceChip,
  rememberEmoji,
  SegmentedControl,
  Toolbar,
} from "@k2b/ui";
import { createSignal, For, type JSX, onCleanup } from "solid-js";
import { DemoCard } from "../DemoCard";
import { DemoGrid, type DemoSection } from "./types";

const initialItems = (): ChatTimelineItem[] => [
  {
    kind: "message",
    id: "question",
    role: "user",
    content: <p>Which component should own the empty state?</p>,
    timeLabel: "09:41",
    attachments: [
      {
        id: "wireframe",
        name: "empty-state.png",
        kind: "image",
        previewUrl: "/assets/logo.svg",
        alt: "Example attachment",
      },
    ],
    actions: [
      {
        id: "copy-question",
        label: "Copy",
        icon: "ti ti-copy",
        copyText: "Which component should own the empty state?",
      },
    ],
  },
  {
    kind: "activity",
    id: "search",
    label: "Searching component exports",
    description: "search_components · @k2b/ui",
    tone: "ai",
    icon: "ti ti-search",
    trailing: (
      <>
        <i class="ti ti-loader-2 k2b-spin" aria-hidden="true" />
        <span class="k2b-sr-only">Running</span>
      </>
    ),
  },
  {
    kind: "activity",
    id: "inspection",
    label: "Read component source",
    description: "read_file · 3 files · 18 ms",
    tone: "success",
    icon: "ti ti-file-search",
    defaultOpen: true,
    content: (
      <CodeDisplay
        title="Tool result"
        language="text"
        lineNumbers={false}
        code={`Placeholder
  state="empty"
  title="No records"
  description="Create the first record."`}
      />
    ),
  },
  {
    kind: "activity",
    id: "failed-tool",
    label: "Could not read release notes",
    description: "fetch_url · Request returned 404",
    tone: "danger",
    icon: "ti ti-world-x",
    content: <p>The application can render recovery actions or the raw tool error here.</p>,
  },
  {
    kind: "message",
    id: "answer",
    role: "assistant",
    content: <p>Keep the state in the application and render it with the portable Placeholder.</p>,
    timeLabel: "09:42",
    actions: [
      {
        id: "copy-answer",
        label: "Copy",
        icon: "ti ti-copy",
        copyText: "Keep the state in the application and render it with the portable Placeholder.",
      },
    ],
  },
];

const demoSkills: ChatCommand[] = [
  {
    id: "release-notes",
    name: "release-notes",
    label: "Release notes",
    section: "skills",
    description: "Write concise release notes",
    icon: "ti ti-sparkles",
    mention: { id: "release-notes", name: "Release notes", kind: "resource", icon: "ti ti-sparkles" },
  },
];
const demoSections = [
  { id: "skills", label: "Skills", searched: true },
  { id: "chat", label: "This chat" },
];
const demoScopes = [{ id: "skill", title: "Skills", words: ["skill", "skills"] }];

const ChatDemo = () => {
  const [draft, setDraft] = createSignal("");
  const [mentions, setMentions] = createSignal<readonly ChatMention[]>([]);
  const [tasksOpen, setTasksOpen] = createSignal(false);
  const [messages, setMessages] = createSignal(initialItems());
  const [model, setModel] = createSignal("fast");
  return (
    <DemoCard
      id="chat"
      chip={[
        { kind: "component", name: "Chat", from: "@k2b/ui" },
        { kind: "component", name: "Chat.Timeline", from: "@k2b/ui" },
        { kind: "component", name: "Chat.Composer", from: "@k2b/ui" },
      ]}
      description="Portable, controlled chat presentation with generic tool activity. The host owns protocol, persistence, uploads, and model execution."
      code={`<Chat>
  <Chat.Timeline items={items()} conversationKey="fibel-demo" />
  <Chat.Composer
    value={draft()}
    onValueChange={setDraft}
    mentions={mentions()}
    onMentionsChange={setMentions}
    accessory={<Chat.Tasks items={tasks} open={tasksOpen()} onOpenChange={setTasksOpen} label="Tasks" progressLabel="0 of 1" statusLabels={taskLabels} />}
    placeholder="Write a message…"
    onSubmit={sendMessage}
    models={models}
    selectedModelId={model()}
    onModelChange={setModel}
    fileSelection={{ onSelect: addFiles }}
    menuActions={menuActions}
    commands={commands}
    commandSections={sections}
    commandScopes={scopes}
    searchCommands={async (query, signal, { scope }) => findCommands(query, signal, scope)}
    contextUsage={{ usage: usage(), contextWindow: 128_000 }}
  />
</Chat>`}
    >
      <Chat class="ui-chat-demo">
        <Chat.Timeline items={messages()} conversationKey="fibel-demo" />
        <Chat.Composer
          value={draft()}
          onValueChange={setDraft}
          placeholder="Try / or /skill release"
          mentions={mentions()}
          onMentionsChange={setMentions}
          accessory={
            <Chat.Tasks
              items={[{ id: "draft", content: "Draft the release notes", status: "in_progress" }]}
              open={tasksOpen()}
              onOpenChange={setTasksOpen}
              label="Tasks"
              progressLabel="0 of 1"
              statusLabels={{ pending: "Pending", in_progress: "In progress", completed: "Completed", cancelled: "Cancelled" }}
            />
          }
          models={[
            { id: "fast", label: "Fast", image: "/assets/logo.svg" },
            { id: "deep", label: "Deep", description: "More reasoning" },
          ]}
          selectedModelId={model()}
          onModelChange={setModel}
          contextSections={[usageBudget(35)]}
          fileSelection={{ onSelect: () => undefined }}
          menuActions={[
            {
              id: "new-chat",
              label: "New chat",
              icon: "ti ti-message-plus",
              onSelect: () => undefined,
            },
          ]}
          commandSections={demoSections}
          commandScopes={demoScopes}
          searchCommands={async (query, _signal, { scope }) =>
            !scope || scope === "skill" ? demoSkills.filter((row) => row.label?.toLowerCase().includes(query.toLowerCase())) : []
          }
          commands={[
            { name: "skills", label: "Choose a skill", description: "Search the Skills list", section: "chat", scope: "skill" },
            {
              name: "summarize",
              label: "Summarize chat",
              description: "Summarize the current conversation",
              section: "chat",
              reason: "Available once the chat has more messages",
            },
          ]}
          contextUsage={{
            modelLabel: model() === "fast" ? "Fast" : "Deep",
            usage: { input: 3_040, output: 180, total: 3_220 },
            contextWindow: 128_000,
          }}
          onSubmit={({ text }) => {
            if (!text) return false;
            const reply = `demo-reply-${messages().length}`;
            setMessages((current) => [
              ...current,
              {
                kind: "message",
                id: `demo-${current.length}`,
                role: "user",
                content: <p>{text}</p>,
                timeLabel: "now",
              },
              { kind: "message", id: reply, role: "assistant", status: "streaming", content: <p>Reading the message.</p> },
            ]);
            // A record with the same id updates its row in place: the reply keeps its element when it completes.
            setTimeout(() => {
              setMessages((current) =>
                current.map((item) =>
                  item.id === reply
                    ? {
                        kind: "message",
                        id: reply,
                        role: "assistant",
                        content: <p>Noted. The host owns what happens next.</p>,
                        actions: [{ id: "copy", label: "Copy", icon: "ti ti-copy", copyText: "Noted. The host owns what happens next." }],
                      }
                    : item,
                ),
              );
            }, 1200);
          }}
        />
      </Chat>
    </DemoCard>
  );
};

const chapterTopics = ["the order for Monday", "the open invoices", "the trade fair stand", "the delivery to Oslo"];
const chapterQuestions = Array.from({ length: 60 }, (_, index) => `Question ${index + 1}: what is left for ${chapterTopics[index % 4]}?`);

/** A long chat with its chapter marks: scroll the wheel over the marks, or press one. */
const ChatChaptersDemo = () => {
  let scrollToAnchor: ((anchorId: string | number) => boolean) | undefined;
  return (
    <DemoCard
      id="chat-chapters"
      chip={{ kind: "component", name: "Chat.Chapters", from: "@k2b/ui" }}
      description="One mark per question at the start edge of a long chat: at most half as high as the chat, in its middle, and with a scroll of its own. Point at a mark to read its question, press it to jump there."
      code={`let scrollToAnchor: ((anchorId: string | number) => boolean) | undefined;

<Chat.Timeline
  items={items()}
  scrollToAnchorRef={(scroll) => {
    scrollToAnchor = scroll;
  }}
  navigation={
    <Chat.Chapters
      chapters={questions().map((question) => ({ anchorId: question.id, title: question.text, text: question.answer }))}
      scrollToAnchor={(anchorId) => scrollToAnchor?.(anchorId) ?? false}
      onLoad={(anchorId) => loadHistoryThrough(anchorId)}
    />
  }
/>`}
    >
      <Chat class="ui-chat-demo">
        <Chat.Timeline
          conversationKey="fibel-chapters"
          items={chapterQuestions.flatMap((question, index): ChatTimelineItem[] => [
            { kind: "message", id: `question-${index}`, role: "user", anchorId: index, content: <p>{question}</p> },
            {
              kind: "message",
              id: `answer-${index}`,
              role: "assistant",
              content: <p>Two steps are open. Both have an owner and a date.</p>,
            },
          ])}
          scrollToAnchorRef={(scroll) => {
            scrollToAnchor = scroll;
          }}
          navigation={
            <Chat.Chapters
              chapters={chapterQuestions.map((title, anchorId) => ({ anchorId, title, text: "Two steps are open." }))}
              scrollToAnchor={(anchorId) => scrollToAnchor?.(anchorId) ?? false}
            />
          }
        />
      </Chat>
    </DemoCard>
  );
};

const ConversationComposerDemo = () => {
  const [draft, setDraft] = createSignal("");
  const [sent, setSent] = createSignal<string[]>([]);
  const [dictation, setDictation] = createSignal<ChatDictationState | null>(null);
  const [hint, setHint] = createSignal<string | undefined>();
  const [sendKey, setSendKey] = createSignal<"enter" | "mod-enter">("enter");
  const [emojiTarget, setEmojiTarget] = createSignal<{ anchor: HTMLElement; insert: (text: string) => void }>();
  const [recent, setRecent] = createSignal<readonly string[]>([]);
  const remember = (emoji: string) => setRecent(rememberEmoji(recent(), emoji));
  let original = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  // Stands in for live dictation: the application owns the audio, the text, and the refinement.
  const dictate = () => {
    if (dictation() !== "listening") {
      original = draft();
      setDraft(`${original}${original ? " " : ""}so we can unload the new saw at seven`);
      setDictation("listening");
      return;
    }
    setDictation("refining");
    timer = setTimeout(() => {
      setDraft(`${original}${original ? " " : ""}So we can unload the new saw at 7:00.`);
      setDictation("refined");
    }, 900);
  };
  return (
    <DemoCard
      id="chat-conversation-composer"
      chip={{ kind: "component", name: "Chat.Composer", from: "@k2b/ui" }}
      description='The conversation variant: one row with attach, a pill field that grows from one line to a third of its size container, and Send. "Aa" opens Bold, Italic and List in a row above the field, emoji and microphone sit inside it, and a hint line never moves it. Type :tada: or :dau for emoji. Tap the microphone to dictate, hold it for a voice message.'
      code={`<Chat.Composer
  variant="conversation"
  value={draft()}
  onValueChange={setDraft}
  onSubmit={({ text }) => send(text)}
  sendKey={settings.sendKey}
  formatting
  emoji={{ onOpen: setEmojiTarget, onPick: remember }}
  microphone={{ onDictate: dictation.toggle, onVoiceMessage: recordVoiceMessage, dictation: dictation.state(), onRestoreOriginal: dictation.restore }}
  hint={hint()}
  placeholder="Message Workshop"
/>
<EmojiPicker.Popover
  anchor={emojiTarget()?.anchor}
  recent={recent()}
  onPick={(emoji) => {
    emojiTarget()?.insert(emoji);
    remember(emoji);
  }}
  onClose={() => setEmojiTarget(undefined)}
/>`}
    >
      <div style={{ display: "flex", "flex-direction": "column", gap: "0.75rem" }}>
        <Toolbar label="Composer settings" wrap>
          <Button size="sm" variant="subtle" onClick={() => setHint(hint() ? undefined : "People without access see only “No access”.")}>
            Toggle a hint
          </Button>
          <Button size="sm" variant="subtle" onClick={() => setDictation(dictation() === "interrupted" ? null : "interrupted")}>
            Interrupt dictation
          </Button>
          <Button size="sm" variant="subtle" onClick={() => setSendKey(sendKey() === "enter" ? "mod-enter" : "enter")}>
            {sendKey() === "enter" ? "Enter sends" : "Ctrl/⌘+Enter sends"}
          </Button>
        </Toolbar>
        <div style={{ display: "flex", "flex-direction": "column", height: "26rem", "container-type": "size" }}>
          <div style={{ flex: "1", "min-height": "0", overflow: "auto" }}>
            <For each={sent()}>{(text) => <MessageRow author={{ name: "Robin Example" }} own text={text} time="now" groupStart />}</For>
          </div>
          <Chat.Composer
            variant="conversation"
            value={draft()}
            onValueChange={(value) => {
              setDraft(value);
              if (dictation() !== "listening" && dictation() !== "refining") setDictation(null);
            }}
            onSubmit={({ text }) => {
              if (!text.trim()) return false;
              setSent((current) => [...current, text]);
              setDictation(null);
            }}
            sendKey={sendKey()}
            formatting
            fileSelection={{ onSelect: () => undefined }}
            emoji={{ onOpen: setEmojiTarget, onPick: remember }}
            microphone={{
              onDictate: dictate,
              onVoiceMessage: () => setHint("A voice message would start recording now."),
              dictation: dictation(),
              onRestoreOriginal: () => {
                setDraft(`${original}${original ? " " : ""}so we can unload the new saw at seven`);
                setDictation(null);
              },
            }}
            hint={hint()}
            placeholder="Message Workshop"
          />
          <EmojiPicker.Popover
            anchor={emojiTarget()?.anchor}
            recent={recent()}
            onPick={(emoji) => {
              emojiTarget()?.insert(emoji);
              remember(emoji);
            }}
            onClose={() => setEmojiTarget(undefined)}
          />
        </div>
      </div>
    </DemoCard>
  );
};

const usageBudget = (percent: number) => ({
  id: "budget",
  title: "Your budget",
  percent,
  value: `${percent}% used`,
  summary: `budget ${percent}% used`,
  content: (
    <>
      <ProgressBar value={percent} size="xs" tone={percent >= 80 ? "warning" : "info"} label="Your budget" />
      <div class="k2b-chat-usage__row">
        <p>Deep · resets Monday, 00:00</p>
        <IconButton label="Refresh" size="xs" onClick={() => undefined}>
          <i class="ti ti-refresh" aria-hidden="true" />
        </IconButton>
      </div>
    </>
  ),
});

const ContextUsageDemo = () => (
  <DemoCard
    id="context-usage"
    chip={{ kind: "component", name: "Chat.ContextUsage", from: "@k2b/ui" }}
    description="One ring for the context and a budget: calm grey at rest, the higher share with a number in the warning colour from 80 % budget or 85 % context."
    code={`<Chat.ContextUsage
  modelLabel="Deep"
  usage={{ input: 18_420, output: 2_140, total: 20_560 }}
  loopUsage={{ total: 31_800 }}
  contextWindow={128_000}
  action={{ id: "compact", label: "Summarize now", icon: "ti ti-arrows-diagonal-minimize-2", onSelect: compact }}
  sections={[{ id: "budget", title: "Your budget", percent: 86, value: "86% used", summary: "budget 86% used", content: <BudgetDetails /> }]}
/>`}
  >
    <div class="flex items-center gap-4">
      {[34, 86].map((percent) => (
        <Chat.ContextUsage
          modelLabel="Deep"
          usage={{ input: 18_420, output: 2_140, total: 20_560 }}
          loopUsage={{ total: 31_800 }}
          contextWindow={128_000}
          action={{ id: "compact", label: "Summarize now", icon: "ti ti-arrows-diagonal-minimize-2", onSelect: () => undefined }}
          sections={[usageBudget(percent)]}
        />
      ))}
    </div>
  </DemoCard>
);

/** The ⓘ a host puts at the end of a step: its details in a `HoverCard`. */
const StepInfo = (props: { title: string; detail: string; content: string; actions?: JSX.Element }) => (
  <HoverCard.Trigger
    triggerClass="k2b-chat-activity__info"
    aria-label={`Details: ${props.title}`}
    align="end"
    width="24rem"
    title={props.title}
    detail={props.detail}
    content={props.content}
    actions={props.actions}
  >
    <i class="ti ti-info-circle" aria-hidden="true" />
  </HoverCard.Trigger>
);

const StepListDemo = () => (
  <DemoCard
    id="chat-step-list"
    chip={[
      { kind: "component", name: "Chat.Activity", from: "@k2b/ui" },
      { kind: "component", name: "HoverCard", from: "@k2b/ui" },
    ]}
    description="One grid for every row: status words, durations, and the ⓘ or chevron end on one edge. Point at an ⓘ for the step's details; only the group opens."
    code={`const StepInfo = (props) => (
  <HoverCard.Trigger triggerClass="k2b-chat-activity__info" aria-label={\`Details: \${props.title}\`} align="end" width="24rem"
    title={props.title} detail={props.detail} content={props.content} actions={props.actions}>
    <i class="ti ti-info-circle" aria-hidden="true" />
  </HoverCard.Trigger>
);

<Chat.Activity tone="ai" label="Analyzed a file, saved 1 table" meta={<>6 steps · <span data-tone="danger">1 failed</span></>} duration="12 s" bodyInset={false} defaultOpen>
  <Chat.Activity icon="ti ti-file-text" label="Read the file “Sales-November.csv”" duration="1 s"
    end={<StepInfo title="Read the file “Sales-November.csv”" detail="1 s" content="412 rows · 38 KB · attached by you" />} />
  <Chat.Activity icon="ti ti-stack-2" label="Loaded tools and knowledge" meta="2 steps" duration="1 s">
    <Chat.Activity icon="ti ti-book" label="Loaded skill “Write code”" duration="1 s" />
    <Chat.Activity icon="ti ti-tool" label="Loaded tool “Calculate”" duration="1 s" />
  </Chat.Activity>
  <Chat.Activity icon="ti ti-calculator" label="Added up the numbers from the file" meta="Failed" metaTone="danger" duration="2 s"
    end={<StepInfo title="Added up the numbers from the file" detail="Failed · 2 s" content="Two rows have no amount. Result: Gustav went on without this result." />} />
  <Chat.Activity icon="ti ti-mail" label="Sent the confirmation to Lena Vogt" meta="Outcome unclear" metaTone="warning" duration="8 s"
    end={<StepInfo title="Sent the confirmation to Lena Vogt" detail="Outcome unclear · 8 s"
      content="Cloud got no answer. Whether the mail went out is not known. Gustav does not send it again."
      actions={<Button size="sm" variant="secondary">Check status</Button>} />} />
</Chat.Activity>`}
  >
    <div class="w-full max-w-[44rem]">
      <Chat.Activity
        tone="ai"
        label="Analyzed a file, saved 1 table"
        meta={
          <>
            6 steps · <span data-tone="danger">1 failed</span>
          </>
        }
        duration="12 s"
        bodyInset={false}
        defaultOpen
      >
        <Chat.Activity
          icon="ti ti-file-text"
          label="Read the file “Sales-November.csv”"
          duration="1 s"
          end={<StepInfo title="Read the file “Sales-November.csv”" detail="1 s" content="412 rows · 38 KB · attached by you" />}
        />
        <Chat.Activity icon="ti ti-stack-2" label="Loaded tools and knowledge" meta="2 steps" duration="1 s">
          <Chat.Activity icon="ti ti-book" label="Loaded skill “Write code”" duration="1 s" />
          <Chat.Activity icon="ti ti-tool" label="Loaded tool “Calculate”" duration="1 s" />
        </Chat.Activity>
        <Chat.Activity
          icon="ti ti-calculator"
          label="Added up the numbers from the file"
          meta="Failed"
          metaTone="danger"
          duration="2 s"
          end={
            <StepInfo
              title="Added up the numbers from the file"
              detail="Failed · 2 s"
              content="Two rows have no amount. Result: Gustav went on without this result."
            />
          }
        />
        <Chat.Activity
          icon="ti ti-mail"
          label="Sent the confirmation to Lena Vogt"
          meta="Outcome unclear"
          metaTone="warning"
          duration="8 s"
          end={
            <StepInfo
              title="Sent the confirmation to Lena Vogt"
              detail="Outcome unclear · 8 s"
              content="Cloud got no answer. Whether the mail went out is not known. Gustav does not send it again."
              actions={
                <Button size="sm" variant="secondary">
                  Check status
                </Button>
              }
            />
          }
        />
      </Chat.Activity>
    </div>
  </DemoCard>
);

const StepRowsDemo = () => (
  <DemoCard
    id="chat-step-rows"
    chip={{ kind: "component", name: "Chat.Activity.Toggle", from: "@k2b/ui" }}
    description="Open the task count to review a partial result. The place chip keeps its link, and the running icon stays solid."
    code={`<div class="flex flex-col gap-1">
  <Chat.Activity icon="ti ti-book" label={<>Read <ReferenceChip kind="object" title="Week 42" href="#chat-step-rows" /></>} />
  <Chat.Activity
    icon="ti ti-alert-triangle"
    tone="warning"
    defaultOpen
    label={<><Chat.Activity.Toggle>3 of 4 tasks</Chat.Activity.Toggle> created in <ReferenceChip kind="place" title="Team Ops" href="#chat-step-rows" /></>}
  >
    <p>Created Check inventory, Plan deliveries, and Prepare the workshop. Schedule pickup could not be created. Try again.</p>
  </Chat.Activity>
  <Chat.Activity busy icon="ti ti-loader-2 k2b-spin" label="Creating 4 tasks in Team Ops …" />
</div>`}
  >
    <div class="flex flex-col gap-1">
      <Chat.Activity
        icon="ti ti-book"
        label={
          <>
            Read <ReferenceChip kind="object" title="Week 42" href="#chat-step-rows" />
          </>
        }
      />
      <Chat.Activity
        icon="ti ti-alert-triangle"
        tone="warning"
        defaultOpen
        label={
          <>
            <Chat.Activity.Toggle>3 of 4 tasks</Chat.Activity.Toggle> created in{" "}
            <ReferenceChip kind="place" title="Team Ops" href="#chat-step-rows" />
          </>
        }
      >
        <p>Created Check inventory, Plan deliveries, and Prepare the workshop. Schedule pickup could not be created. Try again.</p>
      </Chat.Activity>
      <Chat.Activity busy icon="ti ti-loader-2 k2b-spin" label="Creating 4 tasks in Team Ops …" />
    </div>
  </DemoCard>
);

const MailDecisionDemo = () => {
  const [state, setState] = createSignal<ChatDecisionState>("open");
  const [current, setCurrent] = createSignal("running");
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const send = () => {
    setCurrent("running");
    setState("sending");
    timer = setTimeout(() => {
      setCurrent("done");
      setState("decided");
    }, 1200);
  };
  return (
    <DemoCard
      id="chat-mail-decision"
      chip={{ kind: "component", name: "Chat.Decision", from: "@k2b/ui" }}
      description="Review the actual draft, then answer. Sending collapses the question immediately; completion keeps the next paragraph still."
      code={`<Chat.Decision
  state={state()}
  kind={{ label: "Approval", icon: "ti ti-shield-check" }}
  source={{ name: "Mail", icon: "ti ti-mail" }}
  sentence={<>Send <ReferenceChip kind="object" title="Workshop delivery" href="#draft" /> to <ReferenceChip kind="person" name="Lea Berg" />?</>}
  reason={{ text: "You asked to check mail before sending." }}
  details={{ label: "Details from Mail", content: <p>Hello Lea, the delivery is ready for Friday. The attached report includes the revised quantities.</p> }}
  confirm={{ label: "Send to Lea", icon: "ti ti-send", onSelect: send }}
  decline={{ label: "Keep draft", onSelect: () => { setCurrent("declined"); setState("decided"); } }}
  outcome={<Chat.Outcome current={current()} lines={{
    running: { tone: "running", text: "Sending the mail to Lea." },
    done: { tone: "done", text: "Sent the mail to Lea.", time: "09:41" },
    declined: { tone: "off", text: "Kept the draft.", detail: "You declined." },
  }} />}
/>`}
    >
      <Chat.Decision
        state={state()}
        kind={{ label: "Approval", icon: "ti ti-shield-check" }}
        source={{ name: "Mail", icon: "ti ti-mail" }}
        sentence={
          <>
            Send <ReferenceChip kind="object" title="Workshop delivery" icon="ti ti-mail" href="#draft" /> to{" "}
            <ReferenceChip kind="person" name="Lea Berg" />?
          </>
        }
        reason={{ text: "You asked to check mail before sending." }}
        meta={[{ text: "Expires in 9 min", icon: "ti ti-clock" }]}
        details={{
          label: "Details from Mail",
          content: <p>Hello Lea, the delivery is ready for Friday. The attached report includes the revised quantities.</p>,
        }}
        confirm={{ label: "Send to Lea", icon: "ti ti-send", onSelect: send }}
        decline={{
          label: "Keep draft",
          onSelect: () => {
            setCurrent("declined");
            setState("decided");
          },
        }}
        outcome={
          <Chat.Outcome
            current={current()}
            lines={{
              running: { tone: "running", text: "Sending the mail to Lea." },
              done: { tone: "done", text: "Sent the mail to Lea.", time: "09:41" },
              declined: { tone: "off", text: "Kept the draft.", detail: "You declined." },
            }}
          />
        }
      />
      <p>The conversation continues here.</p>
      <Button
        size="sm"
        variant="subtle"
        onClick={() => {
          clearTimeout(timer);
          setState("open");
        }}
      >
        Try again
      </Button>
    </DemoCard>
  );
};

const fieldLines = {
  safe: { text: "Not in the chat history; nobody sees the value again.", icon: "ti ti-shield-lock" },
  held: { text: "Open in another window. Answer there.", icon: "ti ti-devices" },
  empty: { text: "Paste the key first.", icon: "ti ti-alert-circle", tone: "danger" },
  failed: { text: "Saving failed. Try again; your value stays in the field.", icon: "ti ti-alert-circle", tone: "danger" },
  conflict: { text: "Changed meanwhile. Use your value anyway?", icon: "ti ti-alert-triangle", tone: "warning" },
} as const;
const fieldFaces = {
  save: { label: "Save securely", icon: "ti ti-lock" },
  saving: { label: "Saving …", icon: "ti ti-loader-2 k2b-spin" },
  retry: { label: "Try again", icon: "ti ti-refresh" },
  force: { label: "Replace anyway" },
} as const;
const fieldStates = {
  open: { line: "safe", face: "save" },
  saving: { line: "safe", face: "saving", locked: true },
  error: { line: "empty", face: "save", invalid: true },
  failed: { line: "failed", face: "retry" },
  locked: { line: "held", face: "save", locked: true },
  conflict: { line: "conflict", face: "force" },
} as const satisfies Record<string, { line: keyof typeof fieldLines; face: keyof typeof fieldFaces; invalid?: boolean; locked?: boolean }>;
type FieldDemoState = keyof typeof fieldStates;

const DecisionFieldDemo = () => {
  const [view, setView] = createSignal<FieldDemoState>("open");
  const [state, setState] = createSignal<ChatDecisionState>("open");
  const [outcome, setOutcome] = createSignal("saved");
  // The value lives only here, in the host, and never leaves the field.
  const [value, setValue] = createSignal("");
  const row = () => fieldStates[view()];
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const show = (next: FieldDemoState) => {
    clearTimeout(timer);
    setState("open");
    setView(next);
  };
  const save = () => {
    if (!value()) return show("error");
    show("saving");
    return new Promise<void>((done) => {
      timer = setTimeout(() => {
        setValue("");
        setOutcome("saved");
        setState("decided");
        done();
      }, 1200);
    });
  };
  return (
    <DemoCard
      id="chat-decision-field"
      chip={{ kind: "component", name: "Chat.Decision", from: "@k2b/ui" }}
      description="A question that asks for one value. Every state keeps one geometry; the value stays with the host."
      code={`<Chat.Decision
  state={state()}
  kind={{ label: "Secret", icon: "ti ti-key" }}
  sentence={<>Add <strong>Parcel_API</strong>?</>}
  entry={<ChatDecisionField
    facts={[
      { text: "Stays only for you in this chat until you remove it", icon: "ti ti-message-circle" },
      { text: "Goes only to api.parcel.example", icon: "ti ti-world" },
    ]}
    label="Value for Parcel_API" value={value()} onValueChange={setValue}
    placeholder="Paste the key" revealLabel="Show value"
    lines={{ safe: { text: "Not in the chat history …", icon: "ti ti-shield-lock" }, empty: { … } }}
    current={current()} invalid={invalid()} disabled={heldElsewhere()}
    confirm={{ label: "Save securely", icon: "ti ti-lock", alternates: [{ label: "Saving …" }, { label: "Try again" }], onSelect: save }}
    decline={{ label: "Decline", onSelect: decline }}
  />}
  outcome={<Chat.Outcome current="saved" lines={{ saved: { tone: "done", text: "Secret Parcel_API saved" } }} />}
/>`}
    >
      <SegmentedControl
        ariaLabel="Field state"
        value={view()}
        onValueChange={(next) => show(next as FieldDemoState)}
        options={(Object.keys(fieldStates) as FieldDemoState[]).map((value) => ({
          value,
          label: value[0]!.toUpperCase() + value.slice(1),
        }))}
      />
      <Chat.Decision
        state={state()}
        kind={{ label: "Secret", icon: "ti ti-key" }}
        sentence={
          <>
            Add <strong>Parcel_API</strong>?
          </>
        }
        entry={
          <ChatDecisionField
            facts={[
              { text: "Stays only for you in this chat until you remove it", icon: "ti ti-message-circle" },
              { text: "Goes only to api.parcel.example; every request with it asks you first", icon: "ti ti-world" },
            ]}
            label="Value for Parcel_API"
            value={value()}
            onValueChange={(next) => {
              setValue(next);
              if ("invalid" in row()) setView("open");
            }}
            placeholder="Paste the key"
            revealLabel="Show value"
            lines={fieldLines}
            current={row().line}
            invalid={"invalid" in row()}
            disabled={"locked" in row()}
            confirm={{ ...fieldFaces[row().face], alternates: Object.values(fieldFaces), onSelect: save }}
            decline={{
              label: "Decline",
              onSelect: () => {
                setValue("");
                setOutcome("declined");
                setState("decided");
              },
            }}
          />
        }
        outcome={
          <Chat.Outcome
            current={outcome()}
            lines={{
              saved: { tone: "done", text: "Secret Parcel_API saved", time: "19:42" },
              declined: { tone: "off", text: "Secret Parcel_API declined", time: "19:43" },
            }}
          />
        }
      />
      <Button size="sm" variant="subtle" onClick={() => show("open")}>
        Ask again
      </Button>
    </DemoCard>
  );
};

const DecisionPoliciesDemo = () => {
  const [deleteResult, setDeleteResult] = createSignal("done");
  const [deleted, setDeleted] = createSignal(false);
  const [disabledDeclined, setDisabledDeclined] = createSignal(false);
  const [policy, setPolicy] = createSignal("open");
  const [routine, setRoutine] = createSignal("open");
  return (
    <DemoCard
      id="chat-decision-policies"
      chip={{ kind: "component", name: "Chat.Decision", from: "@k2b/ui" }}
      description="Deletion, unavailable answers, a host-owned remember policy, and a routine schedule change. Each question has its own answer."
      code={`<Chat.Decision state={deleted() ? "decided" : "open"}
  kind={{ label: "Approval", icon: "ti ti-shield-check" }}
  source={{ name: "Files", icon: "ti ti-folder" }}
  sentence="Delete the old report?"
  reason={{ text: "This permanently deletes the file.", tone: "danger", icon: "ti ti-trash" }}
  confirm={{ label: "Delete report", onSelect: () => { setDeleted(true); } }}
  decline={{ label: "Keep report", onSelect: keepReport }}
  outcome={<Chat.Outcome current="done" lines={{ done: { tone: "done", text: "Deleted the old report." } }} />}
/>`}
    >
      <div style={{ display: "grid", gap: "2rem" }}>
        <Chat.Decision
          state={deleted() ? "decided" : "open"}
          kind={{ label: "Approval", icon: "ti ti-shield-check" }}
          source={{ name: "Files", icon: "ti ti-folder" }}
          status={{
            label: deleteResult() === "kept" ? "Declined" : "Done",
            icon: "ti ti-circle-check",
            tone: deleteResult() === "kept" ? "off" : "done",
          }}
          sentence="Delete the old report?"
          reason={{ text: "This permanently deletes the file.", tone: "danger", icon: "ti ti-trash" }}
          confirm={{
            label: "Delete report",
            onSelect: () => {
              setDeleted(true);
            },
          }}
          decline={{
            label: "Keep report",
            onSelect: () => {
              setDeleted(true);
              setDeleteResult("kept");
            },
          }}
          outcome={
            <Chat.Outcome
              current={deleteResult()}
              lines={{ done: { tone: "done", text: "Deleted the old report." }, kept: { tone: "off", text: "Kept the old report." } }}
            />
          }
        />
        <Chat.Decision
          state={disabledDeclined() ? "decided" : "open"}
          kind={{ label: "Approval", icon: "ti ti-shield-check" }}
          source={{ name: "Mail", icon: "ti ti-mail" }}
          sentence="Send the draft to Lea?"
          reason={{ text: "You asked to check first." }}
          unavailable={{ text: "Lea no longer has access to the attachment.", tone: "warning", icon: "ti ti-lock" }}
          confirm={{ label: "Send to Lea", onSelect: () => undefined }}
          decline={{
            label: "Keep draft",
            onSelect: () => {
              setDisabledDeclined(true);
            },
          }}
          remember={{ label: "Send without asking next time", onSelect: () => undefined }}
          outcome={<Chat.Outcome current="declined" lines={{ declined: { tone: "off", text: "Kept the draft." } }} />}
        />
        <Chat.Decision
          state={policy() === "open" ? "open" : "decided"}
          kind={{ label: "Approval", icon: "ti ti-shield-check" }}
          source={{ name: "Files", icon: "ti ti-folder" }}
          sentence="Ask before sharing the report?"
          reason={{ text: "Choose the policy for this chat." }}
          confirm={{
            label: "Ask first",
            onSelect: () => {
              setPolicy("ask");
            },
          }}
          decline={{
            label: "Keep current policy",
            onSelect: () => {
              setPolicy("kept");
            },
          }}
          remember={{
            label: "Yes, and remember for this chat",
            onSelect: () => {
              setPolicy("remembered");
            },
          }}
          outcome={
            <Chat.Outcome
              current={policy()}
              lines={{
                ask: { tone: "done", text: "Will ask before sharing." },
                kept: { tone: "off", text: "Kept the current policy." },
                remembered: { tone: "done", text: "Will ask before sharing in this chat." },
              }}
            />
          }
        />
        <Chat.Decision
          state={routine() === "open" ? "open" : "decided"}
          kind={{ label: "Approval", icon: "ti ti-shield-check" }}
          source={{ name: "Code", icon: "ti ti-code" }}
          sentence="Change the weekly report routine?"
          reason={{ text: "Check the new schedule and permissions." }}
          details={{
            label: "Details from Code",
            content: (
              <p>
                Weekly report: move the schedule from Monday to Friday and send to Lea Berg and Tom Weber. May send the report; cannot
                delete files.
              </p>
            ),
          }}
          confirm={{
            label: "Change routine",
            onSelect: () => {
              setRoutine("done");
            },
          }}
          decline={{
            label: "Keep routine",
            onSelect: () => {
              setRoutine("declined");
            },
          }}
          outcome={
            <Chat.Outcome
              current={routine()}
              lines={{ done: { tone: "done", text: "Changed the weekly routine." }, declined: { tone: "off", text: "Kept the routine." } }}
            />
          }
        />
      </div>
    </DemoCard>
  );
};

const OutcomeStatesDemo = () => {
  const [expiredResult, setExpiredResult] = createSignal("done");
  const [expired, setExpired] = createSignal<ChatDecisionState>("expired");
  const [waiting, setWaiting] = createSignal("waiting");
  const [check, setCheck] = createSignal("failed");
  return (
    <DemoCard
      id="chat-outcome-states"
      chip={{ kind: "component", name: "Chat.Outcome", from: "@k2b/ui" }}
      description="History and recovery: done, declined, expired, answer lost, error, waiting, and a failed check. Each outcome reserves only the lines its own flow can reach."
      code={`<Chat.Outcome current="done" lines={{ done: { tone: "done", text: "Sent the report.", time: "09:41" } }} />
<Chat.Outcome current="declined" lines={{ declined: { tone: "off", text: "Kept the draft.", detail: "You declined." } }} />
<Chat.Outcome current="lost" lines={{ lost: { tone: "warning", text: "Your answer could not be confirmed.", detail: "Check the sent folder before trying again." } }} />
<Chat.Outcome current="error" lines={{ error: { tone: "error", text: "The mail could not be sent.", detail: "The mail service is unavailable." } }} />`}
    >
      <div style={{ display: "grid", gap: "1rem" }}>
        <Chat.Outcome current="done" lines={{ done: { tone: "done", text: "Sent the report.", time: "09:41" } }} />
        <Chat.Outcome current="declined" lines={{ declined: { tone: "off", text: "Kept the draft.", detail: "You declined." } }} />
        <Chat.Decision
          state={expired()}
          kind={{ label: "Approval", icon: "ti ti-shield-check" }}
          source={{ name: "Mail", icon: "ti ti-mail" }}
          status={{ label: "Expired", icon: "ti ti-clock-x", tone: "off" }}
          sentence="Send the report now?"
          reason={{ text: "The previous question expired." }}
          confirm={{
            label: "Send report",
            onSelect: () => {
              setExpired("decided");
            },
          }}
          decline={{
            label: "Keep draft",
            onSelect: () => {
              setExpiredResult("declined");
              setExpired("decided");
            },
          }}
          outcome={
            <Chat.Outcome
              current={expired() === "expired" ? "expired" : expiredResult()}
              lines={{
                expired: {
                  tone: "off",
                  icon: "ti ti-clock-x",
                  text: "This question expired.",
                  action: {
                    label: "Ask again",
                    onSelect: () => {
                      setExpired("open");
                    },
                  },
                },
                done: { tone: "done", text: "Sent the report." },
                declined: { tone: "off", text: "Kept the draft." },
              }}
            />
          }
        />
        <Chat.Outcome
          current="lost"
          lines={{
            lost: { tone: "warning", text: "Your answer could not be confirmed.", detail: "Check the sent folder before trying again." },
          }}
        />
        <Chat.Outcome
          current="error"
          lines={{ error: { tone: "error", text: "The mail could not be sent.", detail: "The mail service is unavailable." } }}
        />
        <Chat.Outcome
          current={waiting()}
          lines={{
            waiting: {
              tone: "waiting",
              text: "Waiting for Lea to answer.",
              action: {
                label: "Withdraw",
                onSelect: () => {
                  setWaiting("withdrawn");
                },
              },
            },
            withdrawn: { tone: "off", text: "Withdrew the question." },
          }}
        />
        <Chat.Outcome
          current={check()}
          lines={{
            failed: {
              tone: "warning",
              text: "The attachment check failed.",
              actions: (
                <>
                  <Button size="sm" variant="subtle" onClick={() => setCheck("checked")}>
                    Check again
                  </Button>
                  <Button size="sm" variant="subtle" onClick={() => setCheck("cancelled")}>
                    Keep draft
                  </Button>
                </>
              ),
            },
            checked: { tone: "done", text: "The attachment passed the check." },
            cancelled: { tone: "off", text: "Kept the draft." },
          }}
        />
      </div>
    </DemoCard>
  );
};

const ReferenceChipsDemo = () => (
  <DemoCard
    id="chat-reference-chips"
    chip={{ kind: "component", name: "ReferenceChip", from: "@k2b/ui" }}
    description="Objects, places, people, times, a gone object, and a long title cut in the middle. The full title remains the link's accessible name."
    code={`<ReferenceChip kind="object" title="Delivery report.pdf" icon="ti ti-file-type-pdf" href="#report" />
<ReferenceChip kind="place" title="Workshop" icon="ti ti-folder" href="#workshop" />
<ReferenceChip kind="person" name="Lea Berg" href="#lea" />
<ReferenceChip kind="time" label="Friday, 09:00" dateTime="2026-10-16T09:00:00Z" />
<ReferenceChip kind="object" title="Old draft" gone />
<ReferenceChip kind="object" title="Quarterly delivery report for the entire workshop team October 2026.pdf" href="#report" />`}
  >
    <p style={{ display: "flex", "flex-wrap": "wrap", gap: "0.5rem" }}>
      <ReferenceChip
        kind="object"
        title="Delivery report.pdf"
        icon="ti ti-file-type-pdf"
        accent="var(--k2b-reference-pdf)"
        href="#chat-reference-chips"
      />
      <ReferenceChip kind="place" title="Workshop" icon="ti ti-folder" href="#chat-reference-chips" />
      <ReferenceChip kind="person" name="Lea Berg" href="#chat-reference-chips" />
      <ReferenceChip kind="time" label="Friday, 09:00" dateTime="2026-10-16T09:00:00Z" />
      <ReferenceChip kind="object" title="Old draft" gone />
      <ReferenceChip
        kind="object"
        title="Quarterly delivery report for the entire workshop team October 2026.pdf"
        href="#chat-reference-chips"
      />
    </p>
  </DemoCard>
);

const taskLabels = { pending: "Open", in_progress: "In progress", completed: "Done", cancelled: "Dropped" };
const taskPlan = (current: number): ChatTask[] =>
  ["Write the change", "Check what it may do", "Try the examples", "Submit the version"].map((content, index) => ({
    id: `step-${index}`,
    content,
    status: index < current ? "completed" : index === current ? "in_progress" : "pending",
  }));

const WorkingPlanDemo = () => {
  const [current, setCurrent] = createSignal(1);
  const [open, setOpen] = createSignal(true);
  const items = () => taskPlan(current());
  const done = () => Math.min(current(), 4);
  return (
    <DemoCard
      id="chat-tasks"
      chip={[
        { kind: "component", name: "Chat.Tasks", from: "@k2b/ui" },
        { kind: "component", name: "Chat.TaskList", from: "@k2b/ui" },
      ]}
      description="The working plan above the composer: a plum tray, a progress ring, 32 px rows, and a white highlight that glides to the current step. The header stays at the composer; folding moves only the list's height. A still list shows a stopped plan with the same marks."
      code={`<Chat.Tasks
  items={items()}
  open={open()}
  onOpenChange={setOpen}
  label={allDone() ? "All tasks done" : "Tasks"}
  progressLabel={\`\${done()} of \${counted()}\`}
  statusLabels={{ pending: "Open", in_progress: "In progress", completed: "Done", cancelled: "Dropped" }}
/>

<Chat.TaskList aria-label="Done so far" items={stopped} statusLabels={labels} />`}
    >
      <div style={{ display: "grid", gap: "1rem", "max-width": "47.75rem" }}>
        <div style={{ display: "flex", gap: "0.5rem" }}>
          <Button size="sm" variant="secondary" disabled={current() >= 4} onClick={() => setCurrent((step) => step + 1)}>
            Finish step
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setCurrent(0)}>
            Start over
          </Button>
        </div>
        <Chat.Tasks
          items={items()}
          open={open()}
          onOpenChange={setOpen}
          label={done() === 4 ? "All tasks done" : "Tasks"}
          progressLabel={`${done()} of 4`}
          statusLabels={taskLabels}
        />
        <Chat.Tasks
          items={taskPlan(1)}
          open={false}
          onOpenChange={() => {}}
          label="Tasks"
          progressLabel="1 of 4"
          statusLabels={taskLabels}
        />
        <Chat.Tasks
          items={taskPlan(4)}
          open={false}
          onOpenChange={() => {}}
          label="All tasks done"
          progressLabel="4 of 4"
          statusLabels={taskLabels}
        />
        <Chat.TaskList
          aria-label="Done so far"
          statusLabels={taskLabels}
          items={[
            { id: "a", content: "Wrote the change", status: "completed" },
            { id: "b", content: "Checked what it may do", status: "completed" },
            { id: "c", content: "Try the examples", status: "pending" },
            { id: "d", content: "Export as PDF", status: "cancelled" },
          ]}
        />
      </div>
    </DemoCard>
  );
};

const demos: DemoSection = {
  chat: () => (
    <DemoGrid columns="one">
      <StepListDemo />
      <StepRowsDemo />
      <MailDecisionDemo />
      <DecisionFieldDemo />
      <DecisionPoliciesDemo />
      <OutcomeStatesDemo />
      <ReferenceChipsDemo />
      <WorkingPlanDemo />
      <ChatDemo />
      <ChatChaptersDemo />
      <ConversationComposerDemo />
    </DemoGrid>
  ),
  "context-usage": () => (
    <DemoGrid columns="one">
      <ContextUsageDemo />
    </DemoGrid>
  ),
};

export default demos;
