// Recipe: conversations in the sidebar (a messenger). The `Nav` holds the app's name with "New chat" as an icon
// button at its end, the search, the filters as entries, then the conversations as the app's own rows (`list`), which
// scroll on their own above the foot. The open conversation is the detail beside it: two columns, no list pane and no
// head bar of their own. On the phone the list with its search is the page (`phone: "page"`) and "New chat" floats.
// `searched`: the list holds what matches the search, its hits marked (`Hit`).
import { Avatar, Bar, Button, Canvas, Hit, Input, List, Nav, Notice, Pane, RecordHead, Row, Text, Workspace } from "@k2b/ui/v2";
import { createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";

type Conversation = { id: string; name: string; line: string; time: string; unread?: number };

const conversations: Conversation[] = [
  { id: "workshop", name: "North Workshop", line: "Lena: Can you send the photos to the supplier?", time: "11:53", unread: 2 },
  { id: "delivery", name: "Delivery, week 49", line: "Nora: Pickup on Monday at 7, dock 3.", time: "11:57" },
  { id: "nora", name: "Nora Weber", line: "The invoice lists 12 chairs, but we ordered 10.", time: "11:45", unread: 3 },
  { id: "lena", name: "Lena Hoffmann", line: "Thanks! Then we'll keep Thursday.", time: "11:09" },
  { id: "jonas", name: "Jonas Keller", line: "You: Already done, they'll reply today.", time: "10:22", unread: 1 },
  { id: "trade-fair", name: "Leeds trade fair", line: "You: Has the delivery arrived?", time: "08:57" },
  { id: "mira", name: "Mira Solberg", line: "Can you send the photos to the supplier?", time: "yesterday" },
  { id: "felix", name: "Felix Braun", line: "Thanks, then the plan stands.", time: "yesterday" },
  { id: "sara", name: "Sara Yilmaz", line: "Yes, at 7. Two crates are damaged.", time: "Mon" },
  { id: "ada", name: "Ada Renz", line: "You: Already done.", time: "Sun" },
];

const nora = "nora";
const newChat = { label: "New chat", icon: "message-plus", href: "/chat/new" };

// k2b-ui gap: v2 exports no Thread, Message/bubble, VirtualFeed or Composer. Canvas owns this bounded drawing;
// Avatar, Text, Notice and Input keep their real APIs. No new library part or invented prop is implied.
// The composer is a slot: replace the plain-text demo with the application's composer when one is available.
function ConversationThread(props: { composer: JSX.Element; replies: readonly string[] }) {
  let scroll!: HTMLDivElement;
  let entries!: HTMLDivElement;
  onMount(() => {
    let pinned = true;
    let height = entries.offsetHeight;
    // The reverse scroller starts at 0 (the bottom), also in server-only markup. DOM/text order stays oldest first.
    const read = () => {
      pinned = Math.abs(scroll.scrollTop) <= 2;
    };
    scroll.addEventListener("scroll", read);
    const sizes = new ResizeObserver(() => {
      const next = entries.offsetHeight;
      // When reading history, preserve the same text position as entries arrive or finish laying out.
      scroll.scrollTop = pinned ? 0 : scroll.scrollTop - (next - height);
      height = next;
    });
    sizes.observe(entries);
    onCleanup(() => {
      sizes.disconnect();
      scroll.removeEventListener("scroll", read);
    });
  });
  return (
    <div class="chat-recipe">
      <style>{`
          .chat-recipe { display:flex; flex-direction:column; min-height:0; height:100%; }
          .chat-recipe .thread-head { flex:none; }
          .chat-recipe .thread-head .k2-bar { height:56px; padding-inline:var(--k2-edge); }
          @media (max-width:1023px) { .chat-recipe .thread-head .k2-bar { height:44px; } }
          /* the way back only where the list is not beside the thread */
          @media (min-width:1024px) { .chat-recipe .thread-head [href="/chat"] { display:none; } }
          .chat-recipe .history { display:flex; flex-direction:column-reverse; flex:1; min-height:0; overflow:auto; overflow-anchor:none; }
          .chat-recipe .entries { flex:none; display:grid; gap:12px; padding:16px var(--k2-edge); }
          .chat-recipe .message { display:flex; align-items:flex-start; gap:8px; }
          .chat-recipe .message[data-own] { flex-direction:row-reverse; }
          .chat-recipe .bubble { min-width:0; max-width:32rem; padding:8px 12px; border-radius:var(--k2-r-control); background:var(--k2-canvas); overflow-wrap:anywhere; }
          .chat-recipe .message[data-own] .bubble { background:var(--k2-app-tint); }
          .chat-recipe .byline { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:4px; }
          .chat-recipe .event { text-align:center; }
          .chat-recipe .day { display:flex; align-items:center; gap:12px; }
          .chat-recipe .day::before,.chat-recipe .day::after { content:""; flex:1; border-top:var(--k2-hairline); }
          .chat-recipe .compose { flex:none; border-top:var(--k2-hairline); padding:12px var(--k2-edge); }
          .chat-recipe .compose .k2-input { align-items:flex-end; }
          .chat-recipe .compose .k2-input-end { align-self:flex-end; }
        `}</style>
      {/* Pane back plus head would stack two phone bars. Keep the existing parts in one Canvas-owned head. */}
      <div class="thread-head" data-v2="Thread.Head">
        <Bar
          start={
            <>
              <Button variant="ghost" icon="chevron-left" label="Chats" href="/chat" />
              <RecordHead name="Nora Weber" avatar={{ name: "Nora Weber" }} ids={[{ value: "Purchasing" }]} />
            </>
          }
        />
      </div>
      <div class="history" data-v2="Thread" role="region" aria-label="Messages" tabIndex={0} ref={scroll}>
        <div class="entries" ref={entries}>
          <div class="day">
            <Text type="meta">1 December 2026</Text>
          </div>
          <For
            each={[
              "The delivery arrives tomorrow. Can you check the quantity?",
              "Yes, I'll count the chairs when they come in.",
              "We ordered ten. The list is in the warehouse.",
              "Thanks. I'll compare it with the delivery note.",
              "Please take photos of any damage before we unpack.",
              "Will do. The camera is already at the dock.",
            ]}
          >
            {(text, index) => <ChatMessage own={index() % 2 === 1} time={`16:${10 + index() * 5}`} text={text} />}
          </For>
          <div class="day">
            <Text type="meta">2 December 2026</Text>
          </div>
          <ChatMessage time="11:02" text="The delivery is here. Two crates are damaged." />
          <div class="event">
            <Text type="meta">11:05 · Mira took over</Text>
          </div>
          <Notice tone="note" title="Internal note" meta="Mira · 11:07">
            For the team only: save the photos before the return. Nora can't see this note.
          </Notice>
          <ChatMessage own time="11:10" text="I'll forward the photos and ask for replacements." />
          <ChatMessage time="11:45" text="The invoice lists 12 chairs, but we ordered 10. Please correct it." />
          <For each={props.replies}>{(text) => <ChatMessage own time="11:46" text={text} />}</For>
        </div>
      </div>
      <div class="compose" data-v2="Thread.Composer">
        {props.composer}
      </div>
    </div>
  );
}

function ChatMessage(props: { text: string; time: string; own?: boolean }) {
  const name = () => (props.own ? "Mira Solberg" : "Nora Weber");
  return (
    <div class="message" data-own={props.own ? "" : undefined} data-v2="Thread.Entry">
      <Avatar name={name()} />
      <div class="bubble">
        <div class="byline">
          <Text type="meta">{name()}</Text>
          <Text type="meta">{props.time}</Text>
        </div>
        <Text>{props.text}</Text>
      </div>
    </div>
  );
}

// the hits of a search in words: each place that matches, whatever its case, stands in a `Hit`
const marked = (text: string, word: string): JSX.Element => {
  if (!word) return text;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.split(new RegExp(`(${escaped})`, "i")).map((part, index) => (index % 2 === 1 ? <Hit>{part}</Hit> : part));
};

/** The screen with one conversation open, or none (then the phone shows the list as its page); `search` narrows it. */
function Screen(props: { open?: string; search?: string }) {
  const word = props.search ?? "";
  const shown = conversations.filter((chat) => `${chat.name} ${chat.line}`.toLowerCase().includes(word.toLowerCase()));
  const [draft, setDraft] = createSignal("");
  const [replies, setReplies] = createSignal<string[]>([]);
  // In-memory demonstration only; an application commits through its own service and shows failed sends in place.
  const send = () => {
    if (!draft().trim()) return;
    setReplies([...replies(), draft().trim()]);
    setDraft("");
  };
  return (
    <Workspace
      // a list of conversations needs more room than a few entries
      sidebarWidth={{ min: 280, default: 320 }}
      detail={480}
      primary={props.open ? undefined : newChat}
      sidebar={
        <Nav
          title="Chat"
          icon="messages"
          search={{ label: "Search chats", value: word, onInput: () => undefined }}
          primary={newChat}
          groups={[
            {
              items: [
                { label: "Unread", icon: "mail", count: 6, href: "/chat?filter=unread" },
                { label: "For you", icon: "at", count: 1, href: "/chat/for-you" },
                { label: "Browse channels", icon: "speakerphone", href: "/chat/channels" },
              ],
            },
          ]}
          list={
            <List label="Chats">
              {shown.map((chat) => (
                <Row
                  avatar={{ name: chat.name }}
                  lines={[marked(chat.name, word), marked(chat.line, word)]}
                  meta={chat.unread}
                  unread={chat.unread !== undefined}
                  time={chat.time}
                  current={chat.id === props.open}
                  href={`/chat/c/${chat.id}`}
                />
              ))}
            </List>
          }
          phone="page"
          foot={[{ label: "Archive", icon: "archive", href: "/chat/archive" }]}
        />
      }
    >
      <Pane.Split>
        <Show when={props.open}>
          <Pane detail ownHead label="Nora Weber">
            <Canvas label="Chat history with reply" height="fill">
              <ConversationThread
                replies={replies()}
                composer={
                  <Input
                    multiline
                    rows={1}
                    name="reply"
                    label="Reply to Nora Weber"
                    placeholder="Reply to Nora Weber"
                    value={draft()}
                    onInput={setDraft}
                    end={
                      <Button variant="primary" icon="send" disabled={!draft().trim()} onClick={send}>
                        Send
                      </Button>
                    }
                  />
                }
              />
            </Canvas>
          </Pane>
        </Show>
      </Pane.Split>
    </Workspace>
  );
}

export default function Conversations() {
  return <Screen open={nora} />;
}

export const states = {
  // nothing open: on the phone the list with its search is the page, and "New chat" floats
  list: () => <Screen />,
  // a search: the conversations that match, their hits marked in the name and the last line
  searched: () => <Screen search="deliver" />,
};
