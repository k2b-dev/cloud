import { render } from "solid-js/web";
import { partsOf, reportChange, ThreadsPage } from "./agent-threads.browser-fixture";

const root = document.getElementById("root")!;
const page = window.threadsPage;
page.changed = reportChange;
page.parts = () => partsOf(root);
// An island draws its server's markup again.
page.served = partsOf(root);
root.replaceChildren();
render(() => <ThreadsPage locale={page.locale} url={page.url} first={page.first} />, root);
document.body.dataset.ready = "true";
