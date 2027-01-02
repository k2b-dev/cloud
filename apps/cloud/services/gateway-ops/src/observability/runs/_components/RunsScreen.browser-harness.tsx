import { render } from "solid-js/web";
import { RunsScreenFixture } from "./RunsScreen.browser-fixture";

/** The runs list for a browser test: it renders the address as the page would; the test answers the list API. */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const state = document.documentElement.dataset.state;
const data = state === "worst" || state === "huge" || state === "lanes" || state === "storefailed" ? state : "normal";
render(() => <RunsScreenFixture search={location.search} locale={document.documentElement.lang} data={data} />, host);
document.body.dataset.ready = "true";
