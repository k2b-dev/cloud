import { createSignal } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Pane, type Reaction, Reactions, Section, Text, Workspace } from "../src/v2";

// Reactions under a comment (Reactions): three kinds, one the reader's own, with who reacted as a hint; a press toggles
// the reader's own (the app counts), "+" opens the searchable picker. A second group opens the app's own picker instead, and a
// third shows reactions that are no controls. What happened lands on window for the test.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2ReactionLog?: string[];
  }
}

const log = (entry: string) => {
  if (typeof window !== "undefined") window.__k2ReactionLog?.push(entry);
};

export const Fixture = () => {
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
    const existing = reactions().find((reaction) => reaction.key === emoji);
    if (existing?.own) return;
    if (existing) return toggle(emoji);
    setReactions([...reactions(), { key: emoji, emoji, count: 1, own: true, label: "Du" }]);
  };

  return (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Kommentare">
          <Section title="Kommentare" count="1">
            <Text>Ich habe die Halle für Donnerstag reserviert, Bestätigung folgt.</Text>
            <Reactions label="Reaktionen" reactions={reactions()} onToggle={toggle} add={{ onPick: pick }} />
          </Section>
          <Section title="Schnelle Auswahl">
            <Reactions
              label="Schnelle Reaktionen"
              reactions={[]}
              add={{ label: "Schnell reagieren", choices: ["👍", "❤️", "🙏"], onPick: (emoji) => log(`quick:${emoji}`) }}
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
    </LocaleProvider>
  );
};
