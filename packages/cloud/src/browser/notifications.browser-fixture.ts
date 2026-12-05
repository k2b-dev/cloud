import { browserNotificationClient } from "./notifications";

// What every signed-in page does on load: register the worker and refresh an existing subscription, never prompting.
const root = document.documentElement;
browserNotificationClient.refreshExisting().then(
  (state) => root.setAttribute("data-state", JSON.stringify(state)),
  (error: unknown) => root.setAttribute("data-state", JSON.stringify({ error: String(error) })),
);
