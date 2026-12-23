import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Chat, type ChatChapter, type ChatTimelineItem } from "../src/chat";

declare global {
  interface Window {
    /**
     * Set before the bundle runs. `loaded` counts the last chapters whose messages are there from the start, `answer`
     * is the least height of an answer in px.
     */
    __scene: { chapters: number; loaded: number; answer: number };
    /** The chapters `onLoad` was asked for. */
    __asked: string[];
    /** Settles the pending load. */
    __load: (found: boolean) => void;
    /** Lets the last answer grow by one line in every frame until it is called again. */
    __write: () => void;
    __addChapter: () => void;
  }
}

const topics = ["the order for Monday", "the open invoices", "the trade fair stand", "the delivery to Oslo"];
const title = (turn: number) => `Question ${turn} about ${topics[turn % topics.length]}`;
const chapterOf = (turn: number): ChatChapter => ({
  anchorId: turn,
  title: title(turn),
  kind: "Message",
  text: turn % 7 === 0 ? undefined : `Answer ${turn}: the numbers match the offer, only the travel cost is missing.`,
  details: turn % 5 === 0 ? [{ icon: "paperclip", label: "2 files" }] : [],
  minor: turn % 6 === 0,
});

function Fixture() {
  const [count, setCount] = createSignal(window.__scene.chapters);
  const [first, setFirst] = createSignal(window.__scene.chapters - window.__scene.loaded);
  const [lines, setLines] = createSignal(1);
  let scrollToAnchor: ((anchorId: string | number) => boolean) | undefined;
  let frame: number | undefined;
  window.__asked = [];
  window.__addChapter = () => setCount(count() + 1);
  window.__write = () => {
    if (frame !== undefined) {
      cancelAnimationFrame(frame);
      frame = undefined;
      return;
    }
    const grow = () => {
      setLines(lines() + 1);
      frame = requestAnimationFrame(grow);
    };
    frame = requestAnimationFrame(grow);
  };
  const turns = () => Array.from({ length: count() }, (_, turn) => turn);
  const items = (): ChatTimelineItem[] =>
    turns()
      .slice(first())
      .flatMap((turn) => [
        { kind: "message", id: `q${turn}`, role: "user", anchorId: turn, content: <p>{title(turn)}</p> },
        {
          kind: "message",
          id: `a${turn}`,
          role: "assistant",
          content: (
            <div style={{ "min-height": `${window.__scene.answer}px` }}>
              <p>Answer {turn}: the numbers match the offer, only the travel cost is missing.</p>
              {turn === count() - 1 ? <div class="growing" style={{ height: `${lines() * 24}px` }} /> : undefined}
            </div>
          ),
        },
      ]);
  return (
    <Chat>
      <Chat.Timeline
        items={items()}
        conversationKey="chapters"
        label="Chapters"
        scrollToAnchorRef={(scroll) => {
          scrollToAnchor = scroll;
        }}
        navigation={
          <Chat.Chapters
            chapters={turns().map(chapterOf)}
            scrollToAnchor={(anchorId) => scrollToAnchor?.(anchorId) ?? false}
            onLoad={(anchorId) => {
              window.__asked.push(String(anchorId));
              return new Promise<boolean>((resolve) => {
                window.__load = (found) => {
                  if (found) setFirst(0);
                  resolve(found);
                };
              });
            }}
          />
        }
      />
    </Chat>
  );
}

render(() => <Fixture />, document.getElementById("root")!);
