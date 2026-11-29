import { render } from "solid-js/web";
import { List, Pane, Row, Workspace } from "../src/v2";

// Rows as the My work mockup draws them: a task's title stands out by 500 (`strong`), never by size; an unread
// message still leads in 600, its first two lines; a plain row stays 400.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("row-title-weight: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Meine Arbeit">
        <List label="Heute">
          <Row icon="circle" strong lines={["Angebot an Küche Lindqvist schicken", "Werkstatt Angebote"]} meta="09:30" />
          <Row icon="mail" unread lines={["Rückfrage an Berger Küchen", "Mail-Entwurf"]} meta="10:00" />
          <Row icon="circle" lines={["Agenda entwerfen"]} meta="12:00" />
          <Row icon="mail" strong unread lines={["Freigabe Messe Frühjahr"]} meta="12:30" />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
