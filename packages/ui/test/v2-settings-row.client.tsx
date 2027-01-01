import { hydrate } from "solid-js/web";
import { SettingsRows } from "./v2-settings-row.fixture";

const root = document.getElementById("root")!;
hydrate(() => <SettingsRows scene={root.dataset.scene ?? "en"} />, root);
root.dataset.hydrated = "";
