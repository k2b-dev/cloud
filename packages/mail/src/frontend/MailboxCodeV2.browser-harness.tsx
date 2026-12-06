import type { RunsFixtureVariant } from "@k2b/cloud/ssr/code-page/v2/runs.fixture";
import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import { mailboxCodeV2Props } from "./MailboxCodeV2.fixture";
import MailboxCodeV2, { type MailCodeTab } from "./MailboxCodeV2.island";
import type { MailCodeHistoryState } from "./MailCodeHistory.fixture";

// The mailbox's Code page on v2 from its address, with invented data: `?catchUp=1` and `?history=1` open those tabs,
// `state` picks the history's state and `lang` the language. `?tab=runs` shows the runs tab's month of mockup v4
// (`runs` picks its variant); `&run=` opens today's failed run, `&filter=failed` lists failures only, as the loader
// reads the address. The test serves it inside Cloud's shell.
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const url = new URL(window.location.href);
const locale = url.searchParams.get("lang") === "en" ? "en" : "de";
const tab: MailCodeTab = url.searchParams.get("catchUp") === "1" ? "catchUp" : url.searchParams.get("history") === "1" ? "history" : "code";
const history = (url.searchParams.get("state") ?? "tag") as MailCodeHistoryState;
document.documentElement.lang = locale;
const runs =
  url.searchParams.get("tab") === "runs"
    ? {
        variant: (url.searchParams.get("runs") ?? "usual") as RunsFixtureVariant,
        ...(url.searchParams.has("run") ? { run: "failed" as const } : {}),
        ...(url.searchParams.get("filter") === "failed" ? { filter: "failed" as const } : {}),
      }
    : undefined;
const props = mailboxCodeV2Props({ locale, tab, history, runs });
// an opened entry comes from the address, as the server reads it
const entry = url.searchParams.get("entry");
if (props.history && entry && props.history.items.some((item) => item.id === entry)) props.history.entry = entry;
render(
  () => (
    <LocaleProvider locale={locale}>
      <MailboxCodeV2 {...props} />
    </LocaleProvider>
  ),
  host,
);
document.body.dataset.ready = "true";
