import { createComponent, type JSX } from "solid-js";
import { render } from "solid-js/web";
import * as actions from "../skills/k2b-ui/recipes/actions";
import * as articleTable from "../skills/k2b-ui/recipes/article-table";
import * as calendar from "../skills/k2b-ui/recipes/calendar";
import * as codeField from "../skills/k2b-ui/recipes/code-field";
import * as content from "../skills/k2b-ui/recipes/content";
import * as conversations from "../skills/k2b-ui/recipes/conversations";
import * as detailSheet from "../skills/k2b-ui/recipes/detail-sheet";
import * as dialogForm from "../skills/k2b-ui/recipes/dialog-form";
import * as dialogs from "../skills/k2b-ui/recipes/dialogs";
import * as editableTable from "../skills/k2b-ui/recipes/editable-table";
import * as factsTotalSign from "../skills/k2b-ui/recipes/facts-total-sign";
import * as files from "../skills/k2b-ui/recipes/files";
import * as filteredTable from "../skills/k2b-ui/recipes/filtered-table";
import * as form from "../skills/k2b-ui/recipes/form";
import * as formDetail from "../skills/k2b-ui/recipes/form-detail";
import * as formHeadAction from "../skills/k2b-ui/recipes/form-head-action";
import * as frame from "../skills/k2b-ui/recipes/frame";
import * as home from "../skills/k2b-ui/recipes/home";
import * as illustratedStates from "../skills/k2b-ui/recipes/illustrated-states";
import * as listDetail from "../skills/k2b-ui/recipes/list-detail";
import * as listKeys from "../skills/k2b-ui/recipes/list-keys";
import * as loadingParts from "../skills/k2b-ui/recipes/loading-parts";
import * as mail from "../skills/k2b-ui/recipes/mail";
import * as overview from "../skills/k2b-ui/recipes/overview";
import * as periodPicker from "../skills/k2b-ui/recipes/period-picker";
import * as publicPage from "../skills/k2b-ui/recipes/public-page";
import * as receiptTable from "../skills/k2b-ui/recipes/receipt-table";
import * as record from "../skills/k2b-ui/recipes/record";
import * as recordGroups from "../skills/k2b-ui/recipes/record-groups";
import * as recordScroll from "../skills/k2b-ui/recipes/record-scroll";
import * as rowBox from "../skills/k2b-ui/recipes/row-box";
import * as settings from "../skills/k2b-ui/recipes/settings";
import * as settingsPage from "../skills/k2b-ui/recipes/settings-page";
import * as start from "../skills/k2b-ui/recipes/start";
import * as states from "../skills/k2b-ui/recipes/states";
import * as table from "../skills/k2b-ui/recipes/table";
import * as tableExpand from "../skills/k2b-ui/recipes/table-expand";
import * as tableSigns from "../skills/k2b-ui/recipes/table-signs";
import * as tableWithoutHead from "../skills/k2b-ui/recipes/table-without-head";
import * as tileButtons from "../skills/k2b-ui/recipes/tile-buttons";
import * as touchList from "../skills/k2b-ui/recipes/touch-list";
import * as touchSignature from "../skills/k2b-ui/recipes/touch-signature";
import * as tree from "../skills/k2b-ui/recipes/tree";
import { LocaleProvider } from "../src/intl/locale";

// The recipes of the k2b-ui skill in the browser, as Fibel's Example shows them: the page names a recipe and one of its
// states before this bundle runs; the bundle mounts it in #root. The test then presses what a `press` state names.

type State = (() => JSX.Element) | { render: () => JSX.Element; press: string | readonly string[] };
type Recipe = { default: (props: Record<string, never>) => JSX.Element; states?: Record<string, State> };

const recipes: Record<string, Recipe> = {
  "actions.tsx": actions,
  "article-table.tsx": articleTable,
  "calendar.tsx": calendar,
  "code-field.tsx": codeField,
  "content.tsx": content,
  "conversations.tsx": conversations,
  "detail-sheet.tsx": detailSheet,
  "dialog-form.tsx": dialogForm,
  "dialogs.tsx": dialogs,
  "editable-table.tsx": editableTable,
  "files.tsx": files,
  "filtered-table.tsx": filteredTable,
  "form-detail.tsx": formDetail,
  "form-head-action.tsx": formHeadAction,
  "form.tsx": form,
  "frame.tsx": frame,
  "home.tsx": home,
  "illustrated-states.tsx": illustratedStates,
  "list-detail.tsx": listDetail,
  "list-keys.tsx": listKeys,
  "loading-parts.tsx": loadingParts,
  "mail.tsx": mail,
  "public-page.tsx": publicPage,
  "overview.tsx": overview,
  "period-picker.tsx": periodPicker,
  "receipt-table.tsx": receiptTable,
  "record-groups.tsx": recordGroups,
  "record-scroll.tsx": recordScroll,
  "row-box.tsx": rowBox,
  "facts-total-sign.tsx": factsTotalSign,
  "settings.tsx": settings,
  "record.tsx": record,
  "settings-page.tsx": settingsPage,
  "start.tsx": start,
  "states.tsx": states,
  "table.tsx": table,
  "table-expand.tsx": tableExpand,
  "table-signs.tsx": tableSigns,
  "table-without-head.tsx": tableWithoutHead,
  "tile-buttons.tsx": tileButtons,
  "touch-list.tsx": touchList,
  "touch-signature.tsx": touchSignature,
  "tree.tsx": tree,
};

declare global {
  interface Window {
    __mounted: boolean;
    __recipe?: { name: string; state?: string };
    /** Every recipe with the names of its states and what each one presses. */
    __recipes: Record<string, Record<string, readonly string[]>>;
  }
}

const pressOf = (state: State): readonly string[] =>
  typeof state === "function" ? [] : typeof state.press === "string" ? [state.press] : state.press;
window.__recipes = Object.fromEntries(
  Object.entries(recipes).map(([name, recipe]) => [
    name,
    Object.fromEntries(Object.entries(recipe.states ?? {}).map(([key, state]) => [key, pressOf(state)])),
  ]),
);

const chosen = window.__recipe;
const root = document.getElementById("root");
if (chosen && root) {
  const recipe = recipes[chosen.name];
  if (!recipe) throw new Error(`v2-recipes: no recipe ${chosen.name}`);
  const state = chosen.state ? recipe.states?.[chosen.state] : undefined;
  if (chosen.state && !state) throw new Error(`v2-recipes: ${chosen.name} has no state ${chosen.state}`);
  const view = !state ? recipe.default : typeof state === "function" ? state : state.render;
  render(() => <LocaleProvider locale="en-GB">{createComponent(view, {})}</LocaleProvider>, root);
}
window.__mounted = true;
