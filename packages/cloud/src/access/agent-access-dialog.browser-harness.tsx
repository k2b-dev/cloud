import { openAgentAccess } from "./agent-access-dialog";

/**
 * The access dialog of a shared agent for a browser test, which answers the requests as Core does. `?private` is an agent
 * with which each person has a chat of their own. The signed-in person is Anna Berger.
 */
const ANNA = "10000000-0000-4000-8000-000000000001";
document.body.insertAdjacentHTML(
  "afterbegin",
  `<script id="cloud-shell-data" type="application/json">${JSON.stringify({ profile: { userId: ANNA, name: "Anna Berger" } })}</script>`,
);

const page = window as unknown as { result?: boolean | string };
const privateChats = new URLSearchParams(location.search).has("private");
openAgentAccess(
  { id: "7Kq2Mx", name: privateChats ? "Front desk" : "Lost and found", privateChats },
  { locale: document.documentElement.lang },
).then(
  (wrote) => {
    page.result = wrote;
  },
  (error: Error) => {
    page.result = error.message;
  },
);
