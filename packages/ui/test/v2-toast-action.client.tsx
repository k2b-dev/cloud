import { render } from "solid-js/web";
import { Bar, Button, Canvas, Pane, Text, useToast, Workspace } from "../src/v2";
import { type ShowToast, Toasts } from "../src/v2/toast";

// Toasts with a button of their own words (Spaces after a move through a wormhole: "Zum Ziel" leads to the task in the
// other space; after a deed: "Anzeigen" shows what it made). A toast has one button: retry, undo, then the action.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Deeds?: string[];
    __k2Toast: ShowToast;
    /** Leaves the page: the Workspace (or the caller that owns the toasts) goes. */
    __k2Leave?: () => void;
  }
}

const did = (what: string) => () => (window.__k2Deeds = [...(window.__k2Deeds ?? []), what]);

const Deeds = () => {
  const toast = useToast();
  window.__k2Toast = toast;
  return (
    <Bar
      start={
        <>
          <Button onClick={() => toast("In „Lager“ verschoben", { status: "ok", action: { label: "Zum Ziel", href: "#ziel" } })}>
            Verschieben
          </Button>
          <Button onClick={() => toast("Bericht erstellt", { action: { label: "Anzeigen", onClick: did("show") } })}>Erstellen</Button>
          <Button onClick={() => toast("Karte gelöscht", { undo: did("undo"), action: { label: "Anzeigen", onClick: did("show") } })}>
            Löschen
          </Button>
          <Button onClick={() => toast("Liste veraltet", { action: { label: "Neu laden", href: "" } })}>Prüfen</Button>
        </>
      }
    />
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("toast-action: #root is missing");
window.__k2Leave = render(
  () =>
    window.location.hash === "#standalone" ? (
      <Deeds />
    ) : window.location.hash === "#region" ? (
      <>
        <Toasts />
        <Deeds />
      </>
    ) : (
      <Workspace>
        <Pane label="Board">
          <Canvas label="Board">
            <Deeds />
            <Text>Karten</Text>
          </Canvas>
        </Pane>
      </Workspace>
    ),
  root,
);
window.__k2Mounted = true;
