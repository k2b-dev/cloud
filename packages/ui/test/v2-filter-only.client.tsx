import { hydrate } from "solid-js/web";
import { Page } from "./v2-filter-only.fixture";

const root = document.getElementById("root")!;
hydrate(() => <Page search={location.search} />, root);
document.body.dataset.hydrated = "";
