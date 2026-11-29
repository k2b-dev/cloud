import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Pane, type Reaction, Reactions, Section, Text, Workspace } from "../src/v2";

// Reactions under a comment (Reactions): three kinds, one the reader's own, with who reacted as a hint; a press toggles
// the reader's own (the app counts), "+" offers six emoji. A second group opens the app's own picker instead, and a
// third shows reactions that are no controls. What happened lands on window for the test.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2ReactionLog?: string[];
  }
}

window.__k2ReactionLog = [];
const log = (entry: string) => window.__k2ReactionLog?.push(entry);

const [reactions, setReactions] = createSignal<readonly Reaction[]>([
  { key: "👍", emoji: "👍", count: 3, own: true, label: "Du, Kim Beispiel, Sam Beispiel" },
  { key: "🎉", emoji: "🎉", count: 1, label: "Lee Beispiel" },
  { key: "👀", emoji: "👀", count: 12, label: "Zwölf Personen" },
]);

const toggle = (key: string) => {
  log(`toggle:${key}`);
  setReactions(
    reactions()
      .map((reaction) =>
        reaction.key === key ? { ...reaction, own: !reaction.own, count: reaction.count + (reaction.own ? -1 : 1) } : reaction,
      )
      .filter((reaction) => reaction.count > 0),
  );
};
const pick = (emoji: string) => {
  log(`pick:${emoji}`);
  if (reactions().some((reaction) => reaction.key === emoji)) return toggle(emoji);
  setReactions([...reactions(), { key: emoji, emoji, count: 1, own: true, label: "Du" }]);
};

const root = document.getElementById("root");
if (!root) throw new Error("reactions: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Kommentare">
        <Section title="Kommentare" count="1">
          <Text>Ich habe die Halle für Donnerstag reserviert, Bestätigung folgt.</Text>
          <Reactions
            label="Reaktionen"
            reactions={reactions()}
            onToggle={toggle}
            add={{ label: "Reaktion hinzufügen", choices: ["👍", "❤️", "😄", "🎉", "👀", "🙏"], onPick: pick }}
          />
        </Section>
        <Section title="Eigener Picker" count="1">
          <Reactions
            label="Reaktionen mit eigenem Picker"
            reactions={[{ key: "🙏", emoji: "🙏", count: 2 }]}
            onToggle={(key) => log(`other:${key}`)}
            add={{ label: "Weitere Reaktion", onOpen: (anchor) => log(`open:${anchor.getAttribute("aria-label")}`) }}
          />
        </Section>
        <Section title="Nur lesen" count="1">
          <Reactions label="Reaktionen zum Lesen" reactions={[{ key: "❤️", emoji: "❤️", count: 5 }]} />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
