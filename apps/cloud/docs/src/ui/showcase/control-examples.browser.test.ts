import { launchBrowser } from "../../../../../../packages/ui/test/browser";
import { testVariants } from "./preview.browser-fixture";
import { serveSite, showcases } from "./site.browser-fixture";

// Every variant of what people operate: form fields, actions, menus, dialogs and filters. The checks are those of
// examples.browser.test.ts, which renders the other components. CI runs a WebKit file as one suite, and all of them
// together outgrew its shard.
testVariants("controls", showcases, serveSite(launchBrowser));
