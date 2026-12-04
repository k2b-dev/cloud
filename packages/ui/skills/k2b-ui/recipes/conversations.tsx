// Recipe: conversations in the sidebar (a messenger). The `Nav` holds the app's name with "Neuer Chat" as an icon
// button at its end, the search, the filters as entries, then the conversations as the app's own rows (`list`), which
// scroll on their own above the foot. The open conversation is the detail beside it: two columns, no list pane and no
// head bar of their own. On the phone the list with its search is the page (`phone: "page"`) and "Neuer Chat" floats.
// `searched`: the list holds what matches the search, its hits marked (`Hit`).
import { Avatar, Bar, Button, Canvas, Hit, Input, List, Nav, Notice, Pane, RecordHead, Row, Text, Workspace } from "@k2b/ui/v2";
import { createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";

type Conversation = { id: string; name: string; line: string; time: string; unread?: number };

const conversations: Conversation[] = [
  { id: "werkstatt", name: "Werkstatt Nord", line: "Lena: Kannst du die Fotos an den Lieferanten schicken?", time: "11:53", unread: 2 },
  { id: "lieferung", name: "Lieferung KW 49", line: "Nora: Abholung Montag um 7, Rampe 3.", time: "11:57" },
  { id: "nora", name: "Nora Weber", line: "Die Rechnung listet 12 Stühle, bestellt waren 10.", time: "11:45", unread: 3 },
  { id: "lena", name: "Lena Hoffmann", line: "Danke! Dann bleibt es bei Donnerstag.", time: "11:09" },
  { id: "jonas", name: "Jonas Keller", line: "Du: Schon erledigt, sie antworten heute.", time: "10:22", unread: 1 },
  { id: "messe", name: "Messe Leipzig", line: "Du: Ist die Lieferung angekommen?", time: "08:57" },
  { id: "mira", name: "Mira Solberg", line: "Kannst du die Fotos an den Lieferanten schicken?", time: "gestern" },
  { id: "felix", name: "Felix Braun", line: "Danke, dann bleibt es beim Plan.", time: "gestern" },
  { id: "sara", name: "Sara Yilmaz", line: "Ja, um 7. Zwei Kisten sind beschädigt.", time: "Mo." },
  { id: "ada", name: "Ada Renz", line: "Du: Schon erledigt.", time: "So." },
];

const nora = "nora";
const newChat = { label: "Neuer Chat", icon: "message-plus", href: "/chat/new" };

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
          @media (max-width:767px) { .chat-recipe .thread-head .k2-bar { height:44px; } }
          /* the way back only where the list is not beside the thread */
          @media (min-width:768px) { .chat-recipe .thread-head [href="/chat"] { display:none; } }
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
              <RecordHead name="Nora Weber" avatar={{ name: "Nora Weber" }} ids={[{ value: "Einkauf" }]} />
            </>
          }
        />
      </div>
      <div class="history" data-v2="Thread" role="region" aria-label="Nachrichten" tabIndex={0} ref={scroll}>
        <div class="entries" ref={entries}>
          <div class="day">
            <Text type="meta">1. Dezember 2026</Text>
          </div>
          <For
            each={[
              "Morgen kommt die Lieferung. Kannst du die Stückzahl prüfen?",
              "Ja, ich zähle die Stühle bei der Annahme.",
              "Die Bestellung umfasst zehn Stück, die Liste liegt im Lager.",
              "Danke. Ich gleiche sie mit dem Lieferschein ab.",
              "Bitte halte auch Schäden mit Fotos fest, bevor wir auspacken.",
              "Mache ich. Die Kamera liegt schon an der Rampe bereit.",
            ]}
          >
            {(text, index) => <ChatMessage own={index() % 2 === 1} time={`16:${10 + index() * 5}`} text={text} />}
          </For>
          <div class="day">
            <Text type="meta">2. Dezember 2026</Text>
          </div>
          <ChatMessage time="11:02" text="Die Lieferung ist da, zwei Kisten sind beschädigt." />
          <div class="event">
            <Text type="meta">11:05 · Mira hat übernommen</Text>
          </div>
          <Notice tone="note" title="Interne Notiz" meta="Mira · 11:07">
            Nur für das Team: Die Fotos vor der Rückgabe sichern. Nora sieht diese Notiz nicht.
          </Notice>
          <ChatMessage own time="11:10" text="Ich schicke die Fotos weiter und frage nach Ersatz." />
          <ChatMessage time="11:45" text="Die Rechnung listet 12 Stühle, bestellt waren 10. Ich bitte um Korrektur." />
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
      detailEmpty={{ icon: "messages", text: "Kein Chat geöffnet" }}
      primary={props.open ? undefined : newChat}
      sidebar={
        <Nav
          title="Chat"
          icon="messages"
          search={{ label: "Chats durchsuchen", value: word, onInput: () => undefined }}
          primary={newChat}
          groups={[
            {
              items: [
                { label: "Ungelesen", icon: "mail", count: 6, href: "/chat?filter=unread" },
                { label: "Für dich", icon: "at", count: 1, href: "/chat/for-you" },
                { label: "Kanäle entdecken", icon: "speakerphone", href: "/chat/channels" },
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
          foot={[{ label: "Archiv", icon: "archive", href: "/chat/archive" }]}
        />
      }
    >
      <Pane.Split>
        <Show when={props.open}>
          <Pane detail ownHead label="Nora Weber">
            <Canvas label="Chatverlauf mit Antwort" height="fill">
              <ConversationThread
                replies={replies()}
                composer={
                  <Input
                    multiline
                    rows={1}
                    name="reply"
                    label="Antwort an Nora Weber"
                    placeholder="Antwort an Nora Weber"
                    value={draft()}
                    onInput={setDraft}
                    end={
                      <Button variant="primary" icon="send" disabled={!draft().trim()} onClick={send}>
                        Senden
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
  // nothing open: on the phone the list with its search is the page, and "Neuer Chat" floats
  list: () => <Screen />,
  // a search: the conversations that match, their hits marked in the name and the last line
  searched: () => <Screen search="liefer" />,
};
