import { createSignal } from "solid-js";
import { Nav, Pane, Text, Workspace } from "../src/v2";

// A mailbox's sidebar as the mockup draws it (mail.html): the folders of the open mailbox, then "Mehr", which folds the
// archive, the bin and spam away, then the mailbox's own folders. A second folding entry holds the open folder, so it
// starts open. "Spam" opens in place, so the open entry can move into a closed fold. The group has a "…" with its deeds,
// the mailbox "Kontakt" a "…" of its own; each deed lands in `window.__navDeeds`. `window.__newMail` raises the count of
// "Kontakt", as live mail does: the app builds the whole model again, and nothing that is open may close.

declare global {
  interface Window {
    __openSpam?: () => void;
    __navDeeds?: string[];
    __newMail?: () => void;
    __navHintAccessory?: (value: "both" | "count" | "status" | "none") => void;
  }
}

const did = (deed: string) => () => {
  window.__navDeeds = [...(window.__navDeeds ?? []), deed];
};

export function Demo() {
  const [current, setCurrent] = createSignal("Offen");
  const [unread, setUnread] = createSignal(7);
  const [hintAccessory, setHintAccessory] = createSignal<"both" | "count" | "status" | "none">("both");
  if (typeof window !== "undefined") {
    window.__openSpam = () => setCurrent("Spam");
    window.__newMail = () => setUnread(unread() + 1);
    window.__navHintAccessory = setHintAccessory;
  }
  const place = (label: string, icon: string) => ({
    label,
    hint: label === "Posteingang" ? "Neue Nachrichten aller verbundenen Postfächer, die noch auf eine Antwort warten." : undefined,
    icon,
    nested: true,
    current: current() === label,
    onClick: () => setCurrent(label),
  });
  return (
    <Workspace
      collapsible
      sidebar={
        <Nav
          title="Mail"
          icon="mail"
          groups={[
            {
              label: "Postfächer",
              action: {
                label: "Postfächer verwalten",
                items: [
                  { label: "Neues Postfach", icon: "mail-plus", onClick: did("new-mailbox") },
                  { label: "Gelöschte Postfächer", icon: "trash", onClick: did("deleted-mailboxes") },
                ],
              },
              items: [
                {
                  label: "Kontakt",
                  icon: "flag",
                  count: unread(),
                  onClick: did("open:kontakt"),
                  menu: [
                    { label: "Lösen", icon: "pinned-off", onClick: did("unpin:kontakt") },
                    { label: "Ausblenden", icon: "eye-off", onClick: did("hide:kontakt") },
                  ],
                },
                {
                  ...place("Posteingang", "inbox"),
                  count: ["both", "count"].includes(hintAccessory()) ? 3 : undefined,
                  dot: ["both", "status"].includes(hintAccessory()) ? "ok" : undefined,
                },
                place("Gesendet", "send"),
                {
                  label: "Mehr",
                  icon: "dots",
                  hint: "Archiv, Papierkorb und Spam dieses Postfachs anzeigen und verwalten.",
                  nested: true,
                  items: [place("Archiv", "archive"), place("Papierkorb", "trash"), place("Spam", "alert-octagon")],
                },
                // a sync of the mailbox runs here, and one finished in "Rechnungen"
                { ...place("Lieferanten", "folder"), dot: "running" },
                { label: "Rechnungen", icon: "folders", dot: "ok", items: [place("Offen", "folder"), place("Bezahlt", "folder")] },
                // the rest of a long group in place: its words alone do not say what it shows, its spoken label does
                { label: "12 weitere", icon: "dots", spokenLabel: "12 weitere Postfächer", onClick: did("more-mailboxes") },
              ],
            },
          ]}
        />
      }
    >
      <Pane label="Liste">
        <Text>{current()}</Text>
      </Pane>
    </Workspace>
  );
}
