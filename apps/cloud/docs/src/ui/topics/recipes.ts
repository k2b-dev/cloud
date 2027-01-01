import { readTableLayout } from "@k2b/ui/v2";
import { createComponent, type JSX } from "solid-js";
import * as actions from "../../../../../../packages/ui/skills/k2b-ui/recipes/actions";
import * as articleTable from "../../../../../../packages/ui/skills/k2b-ui/recipes/article-table";
import * as calendar from "../../../../../../packages/ui/skills/k2b-ui/recipes/calendar";
import * as codeField from "../../../../../../packages/ui/skills/k2b-ui/recipes/code-field";
import * as content from "../../../../../../packages/ui/skills/k2b-ui/recipes/content";
import * as conversations from "../../../../../../packages/ui/skills/k2b-ui/recipes/conversations";
import * as detailSheet from "../../../../../../packages/ui/skills/k2b-ui/recipes/detail-sheet";
import * as dialogForm from "../../../../../../packages/ui/skills/k2b-ui/recipes/dialog-form";
import * as dialogs from "../../../../../../packages/ui/skills/k2b-ui/recipes/dialogs";
import * as editableTable from "../../../../../../packages/ui/skills/k2b-ui/recipes/editable-table";
import * as factsTotalSign from "../../../../../../packages/ui/skills/k2b-ui/recipes/facts-total-sign";
import * as files from "../../../../../../packages/ui/skills/k2b-ui/recipes/files";
import * as filteredTable from "../../../../../../packages/ui/skills/k2b-ui/recipes/filtered-table";
import * as form from "../../../../../../packages/ui/skills/k2b-ui/recipes/form";
import * as formDetail from "../../../../../../packages/ui/skills/k2b-ui/recipes/form-detail";
import * as formHeadAction from "../../../../../../packages/ui/skills/k2b-ui/recipes/form-head-action";
import * as frame from "../../../../../../packages/ui/skills/k2b-ui/recipes/frame";
import * as home from "../../../../../../packages/ui/skills/k2b-ui/recipes/home";
import * as illustratedStates from "../../../../../../packages/ui/skills/k2b-ui/recipes/illustrated-states";
import * as listDetail from "../../../../../../packages/ui/skills/k2b-ui/recipes/list-detail";
import * as listKeys from "../../../../../../packages/ui/skills/k2b-ui/recipes/list-keys";
import * as loadingParts from "../../../../../../packages/ui/skills/k2b-ui/recipes/loading-parts";
import * as mail from "../../../../../../packages/ui/skills/k2b-ui/recipes/mail";
import * as overview from "../../../../../../packages/ui/skills/k2b-ui/recipes/overview";
import * as periodPicker from "../../../../../../packages/ui/skills/k2b-ui/recipes/period-picker";
import * as publicPage from "../../../../../../packages/ui/skills/k2b-ui/recipes/public-page";
import * as receiptTable from "../../../../../../packages/ui/skills/k2b-ui/recipes/receipt-table";
import * as record from "../../../../../../packages/ui/skills/k2b-ui/recipes/record";
import * as recordGroups from "../../../../../../packages/ui/skills/k2b-ui/recipes/record-groups";
import * as recordScroll from "../../../../../../packages/ui/skills/k2b-ui/recipes/record-scroll";
import * as rowBox from "../../../../../../packages/ui/skills/k2b-ui/recipes/row-box";
import * as settings from "../../../../../../packages/ui/skills/k2b-ui/recipes/settings";
import * as settingsPage from "../../../../../../packages/ui/skills/k2b-ui/recipes/settings-page";
import * as start from "../../../../../../packages/ui/skills/k2b-ui/recipes/start";
import * as states from "../../../../../../packages/ui/skills/k2b-ui/recipes/states";
import * as table from "../../../../../../packages/ui/skills/k2b-ui/recipes/table";
import * as tableExpand from "../../../../../../packages/ui/skills/k2b-ui/recipes/table-expand";
import * as tableSigns from "../../../../../../packages/ui/skills/k2b-ui/recipes/table-signs";
import * as tableWithoutHead from "../../../../../../packages/ui/skills/k2b-ui/recipes/table-without-head";
import * as tileButtons from "../../../../../../packages/ui/skills/k2b-ui/recipes/tile-buttons";
import * as touchList from "../../../../../../packages/ui/skills/k2b-ui/recipes/touch-list";
import * as touchSignature from "../../../../../../packages/ui/skills/k2b-ui/recipes/touch-signature";
import * as tree from "../../../../../../packages/ui/skills/k2b-ui/recipes/tree";

// The skill's tsconfig resolves @k2b/ui/v2 to source. Its provider must share that Solid context,
// so the recipe's controls and sample data use the same English locale.
export { LocaleProvider as RecipeLocaleProvider } from "../../../../../../packages/ui/src/intl";

/**
 * One state a recipe offers beside its default screen, such as `empty`, `loading` or `failed`.
 *
 * - A function renders the state on the server and in the browser, like the default screen.
 * - `{ render, press }` renders the screen and, after it hydrated in the browser, presses what `press` names, in
 *   order: the accessible name of a button, then the names of menu items. Overlays (`Menu`, `Popover`, `Dialog`,
 *   toasts) render nothing on the server and open only through their real behaviour, so such a state opens them the
 *   way a person would.
 */
export type RecipeState = (() => JSX.Element) | { render: () => JSX.Element; press: string | readonly string[] };

/**
 * A recipe of the skill `k2b-ui`: a file under `packages/ui/skills/k2b-ui/recipes/` whose default export is the whole
 * screen, rendered without props, and whose optional `states` export holds its other states by name. The default may
 * take optional props that its states pass (`<OpenInvoices loading />`).
 */
export type RecipeModule = {
  default: (props: Record<never, never>) => JSX.Element;
  states?: Readonly<Record<string, RecipeState>>;
};

/** Recipes and the library's own words share the guide's English locale. */
const RECIPE_LOCALE = "en-GB";

/** Every recipe by its file name without `.tsx`. A new recipe file is one line here; a test fails on a missing one. */
export const recipes = {
  actions,
  "article-table": articleTable,
  calendar,
  "code-field": codeField,
  content,
  conversations,
  "detail-sheet": detailSheet,
  "dialog-form": dialogForm,
  dialogs,
  "editable-table": editableTable,
  files,
  "filtered-table": filteredTable,
  form,
  "form-detail": formDetail,
  "form-head-action": formHeadAction,
  frame,
  home,
  "illustrated-states": illustratedStates,
  "list-detail": listDetail,
  "list-keys": listKeys,
  "loading-parts": loadingParts,
  mail,
  "public-page": publicPage,
  overview,
  "period-picker": periodPicker,
  "receipt-table": receiptTable,
  record,
  "record-groups": recordGroups,
  "record-scroll": recordScroll,
  "row-box": rowBox,
  "facts-total-sign": factsTotalSign,
  "settings-page": settingsPage,
  settings,
  start,
  states,
  table,
  "table-expand": tableExpand,
  "table-signs": tableSigns,
  "table-without-head": tableWithoutHead,
  "tile-buttons": tileButtons,
  "touch-list": touchList,
  "touch-signature": touchSignature,
  tree,
} satisfies Record<string, RecipeModule>;

export type RecipeName = keyof typeof recipes;

export const isRecipeName = (name: string): name is RecipeName => Object.hasOwn(recipes, name);

/** Every recipe name, in file order. */
export const recipeNames: readonly RecipeName[] = Object.keys(recipes).filter(isRecipeName);

/** The states of a recipe beside its default, in the order the file declares them. */
export const recipeStates = (name: RecipeName): Readonly<Record<string, RecipeState>> => {
  const recipe: RecipeModule = recipes[name];
  return recipe.states ?? {};
};

/** The language used by every recipe. */
export const recipeLocale = () => RECIPE_LOCALE;

/** Only the live tables opt in. Named scenes always render their own fixed example. */
export function readRecipeTable(name: RecipeName, request: Request) {
  if (name !== "article-table" && name !== "receipt-table" && name !== "filtered-table") return;
  return {
    initial: recipes[name].readView(new URL(request.url).searchParams),
    layout: { key: name, initial: readTableLayout(request.headers.get("cookie"), name) },
  };
}
export type RecipeTable = ReturnType<typeof readRecipeTable>;

/** What a state renders and, for a state that opens an overlay, what is pressed after hydration. */
export const resolveRecipeState = (name: RecipeName, state: string | undefined) => {
  const recipe: RecipeModule = recipes[name];
  if (!state) return { render: (table?: RecipeTable) => createComponent(recipe.default, table ?? {}), press: [] as readonly string[] };
  // only the recipe's own states: `__proto__`, `constructor` or `toString` come from every object and are none
  const states = recipeStates(name);
  if (!Object.hasOwn(states, state)) return undefined;
  const found = states[state];
  if (!found) return undefined;
  if (typeof found === "function") return { render: found, press: [] as readonly string[] };
  return { render: found.render, press: typeof found.press === "string" ? [found.press] : found.press };
};
