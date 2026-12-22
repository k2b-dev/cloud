# Settings

`SettingsPage` is the flat shell for a dedicated settings route. It owns one
page heading, a scrolling content region, optional header actions, and an
optional fixed footer. It deliberately adds no outer card or dialog frame.

## Use SettingsPage

Use the page for a dedicated route with its own heading and save controls.
For several categories in one window, use
[`SettingsDialog`](/en/ui/v2/dialogs-and-overlays#settings-in-one-window) from `@k2b/ui/v2`.
A page with a shareable URL can keep its own navigation and use the
[settings page example](/en/ui/v2/forms-and-input#a-settings-page) in v2.

## Import

```tsx
import {
  Button,
  readSettingsError,
  sameSettingValue,
  SettingsCollection,
  SettingsField,
  SettingsGroup,
  SettingsPage,
  SaveStatus,
  SettingsPanelFooter,
  SettingsSaveBar,
  SettingsSection,
  TextInput,
} from "@k2b/ui";
```

## Compose a full settings page

Keep the page flat: place sections directly in `SettingsPage`, and put save
state in `footer`. Do not wrap a dedicated route in `PanelDialog` merely to
create another outer surface.

```tsx
<SettingsPage
  title="Project settings"
  subtitle="Identity and defaults"
  icon="ti ti-settings"
  actions={<Button variant="secondary">Test connection</Button>}
  footer={<SettingsPanelFooter {...saveState} />}
>
  <SettingsSection title="Identity" icon="ti ti-id">
    <SettingsField {...fieldProps}>…</SettingsField>
  </SettingsSection>
</SettingsPage>
```

`SettingsSection` groups one coherent set of page settings. It renders like
`SettingsGroup`: a heading, an optional subtitle, and its fields directly on
the page surface, with no card, header rule, or lines between fields. 1.5rem
of space separates sections, so the page stays the only frame. The type scale
has four steps: 18 px page title, 14 px section and group titles, 13 px field
names and content, 12 px help. From 860 px of its own width, a section puts
its heading in a 168 px column beside its fields; the heading stays in view
while the fields scroll. Narrower, the heading sits above them. Header actions stay
beside the heading while it keeps about 16rem and wrap below it otherwise, so
a single icon action still fits on a phone. Actions that do not fit on one
row wrap onto further rows and never reach past the section's edge. The
section icon and its heading always share a line. Keep `PanelDialog.Section` inside dialogs; it
intentionally has a different containment contract.

Put a shared action, such as a documentation link, once in the page
`actions`. Give a section its own action only when it leads somewhere the page
action does not, such as a different article rather than an anchor in the
page's article, and prefer a compact `IconButtonLink` with a label that names
the section.

A `SettingsSection` used outside a `SettingsPage`, for example between framed
blocks on a detail page, still draws no card. Wrap it in `Paper` there when
its neighbours are framed.

Group related fields in `SettingsGroup`. Use `SettingsCollection` to manage a list of items.

## Show the save status in a column head

In a settings area built from `AppWorkspace` levels, the form level shows its
save state in the level head instead of a footer. `SaveStatus` keeps one fixed
place there: the state, then Discard and Save.

```tsx
<AppWorkspace.MainPane
  id="detail"
  label="Retention"
  actions={<SaveStatus state={state()} savedAt={savedAt()} onDiscard={discard} onSave={save} />}
>
  …
</AppWorkspace.MainPane>
```

`state` is `saved`, `draft`, `saving`, `failed`, `invalid`, `unknown`, or
`readonly`. The status reserves its width, so a change of state never moves the
title or the buttons. Discard and Save stay in place and are disabled while
nothing waits; with `invalid` or `saveDisabled`, Save stays disabled, and with
`readonly` both buttons are gone. Show the reason for `failed`, `invalid`, and
`unknown` at the field or above the form. For `unknown`, the connection broke
during the save: offer to check the current state rather than to save again.
On a phone, put the same status at the bottom of the level when the head has no
room.

## Compose flat groups and collections

`SettingsGroup` owns one subsection heading, description, named action slot,
and a quiet content rhythm. Use `SettingsGroup.Action` for visual actions
instead of passing JSX through an action prop.

`SettingsCollection` owns one entity-list heading, compact empty state, and
semantic list. Add its primary action through `SettingsCollection.Action`.
Each `SettingsCollection.Item` accepts scalar title and description data; put
visual status and controls in `SettingsCollection.Item.Status` and
`SettingsCollection.Item.Actions`.

Use `SettingsCollection.Item.Reorder` inside the actions slot for an ordered
collection. Pass the current zero-based `index`, total `count`, and an `onMove`
callback. It owns accessible move-up and move-down controls and disables moves
at the collection boundaries. The application still owns the reordered state,
persistence, optimistic updates, rollback, and announcements after a move.

The collection does not create, update, delete, sort, authorize, or confirm
anything. The application supplies those behaviors through the controls it
composes into the named slots. Use a specialized editor such as `TagEditor` or
`PermissionEditor` when that complete interaction already exists.

## Compose form state

`SettingsField` groups a label, required description, reactive error accessor,
optional reactive dirty accessor, and a control. Use its render-function child
and pass `describedBy` to the control's `aria-describedby` so screen readers
announce the visible description and current validation error.

One setting is one row: the name with one sentence of help, the control, and
an optional `source`. From 640 px of the field's own width (not the viewport),
the three share a line in fixed columns, so every name, control, and source of
a page starts at one edge; this holds in dialogs too. Narrower, the source
stays beside the name and the control takes the full width below. Messages
about the value, such as an error, a conflict, or an unreadable stored value,
sit under the control. `width` sizes the control by kind: `short` for a number
(160 px with its steppers), `medium` for a choice (280 px), `long` for text
(the column, default), and `full` for an editor, which keeps its name above it.
`source` says where the value comes from, such as "Default", or offers the one
way back: a `Button variant="text"` there reads as quiet text. Show Reset only
for a value of its own, and keep Undo at the same place while a reset waits
for Save. The field has no side inset; the surface around it owns the edge,
and `id` names the row for a link to one setting.

`SettingsSaveBar` uses reactive `changeCount` and `loading` accessors. It
appears only while the count is greater than zero and disables its actions
while loading. Use reactive `saveDisabled` when validation should disable Save
without preventing Discard.

`SettingsPanelFooter` provides the same status and actions for a surrounding
panel footer. It remains visible with `No unsaved changes`, disables both
actions until a change exists, and accepts `saveVariant` for the shared button
hierarchy. It also accepts `saveDisabled` for field validation.

`sameSettingValue` performs the JSON-based, order-sensitive comparison used by
settings forms. `readSettingsError(response, fallback)` reads the shared
`message` and per-field `errors` response shape. These helpers do not perform a
request or select a persistence backend.

## API reference

### Settings content

```ts
type SettingsPageProps = {
  title: JSX.Element; subtitle?: JSX.Element; icon?: string; actions?: JSX.Element; children: JSX.Element;
  footer?: JSX.Element; scrollPreserveKey?: string; class?: string; style?: JSX.CSSProperties | string;
};

type SettingsSectionProps = {
  title: JSX.Element; subtitle?: JSX.Element; icon?: string; actions?: JSX.Element; children: JSX.Element;
  class?: string;
};

type SettingsGroupProps = {
  title: JSX.Element; description?: JSX.Element; children: JSX.Element; class?: string;
};

type SettingsGroupActionProps = {
  children: JSX.Element;
};

type SettingsFieldWidth = "short" | "medium" | "long" | "full";

type SettingsFieldProps = {
  label: string; description: string; error: MaybeAccessor<string | undefined>;
  changed?: MaybeAccessor<boolean>; source?: JSX.Element; width?: SettingsFieldWidth; id?: string;
  children: JSX.Element | ((control: SettingsFieldControlProps) => JSX.Element); class?: string;
};

type SettingsFieldControlProps = {
  describedBy: () => string;
};

type SettingsSaveBarProps = {
  changeCount: MaybeAccessor<number>; loading: MaybeAccessor<boolean>; saveDisabled?: MaybeAccessor<boolean>;
  onDiscard: () => void; onSave: () => void; saveLabel?: string; saveVariant?: ButtonVariant; class?: string;
};

type SettingsPanelFooterProps = SettingsSaveBarProps;

type SaveStatusState = "saved" | "draft" | "saving" | "failed" | "invalid" | "unknown" | "readonly";
type SaveStatusProps = {
  state: MaybeAccessor<SaveStatusState>; savedAt?: MaybeAccessor<string | undefined>; invalidCount?: MaybeAccessor<number>;
  onDiscard?: () => void; onSave?: () => void; saveLabel?: string; saveDisabled?: MaybeAccessor<boolean>; class?: string;
};

```

### Collections

```ts
type SettingsCollectionProps = {
  title: JSX.Element; description?: JSX.Element; empty?: JSX.Element; children?: JSX.Element; class?: string;
};

type SettingsCollectionActionProps = {
  children: JSX.Element;
};

type SettingsCollectionItemProps = {
  title: JSX.Element; description?: JSX.Element; icon?: JSX.Element; children?: JSX.Element;
};

type SettingsCollectionItemStatusProps = {
  children: JSX.Element;
};

type SettingsCollectionItemActionsProps = {
  children: JSX.Element;
};

type SettingsCollectionItemReorderProps = {
  label: string; index: number; count: number; disabled?: boolean; onMove: (direction: -1 | 1) => void;
};
```

Pass an accessor wherever the type requires one. `MaybeAccessor<T>` accepts
either `T` or `() => T`. Compound slots follow their prop names, such as
`SettingsCollection.Item.Reorder`. See [menus](/en/ui/actions/menus#api-reference)
for `DropdownItem`. Give the input in a `SettingsField` an accessible name.
Forward `describedBy()` to associate the description and any error with the input.

`sameSettingValue(left: unknown, right: unknown): boolean` compares JSON serialization, so use it for JSON-compatible setting values. `readSettingsError(response: Response, fallback: string)` resolves to `{ message: string; fields: Record<string, string> }`, reading `message` and `errors` from response JSON; malformed JSON uses the fallback and empty fields.

## Accessibility

`SettingsGroup`, `SettingsCollection`, and collection items create their own
heading and list semantics. Visual collection actions still need the
accessible names required by their underlying controls.

Errors render as alerts, and the dirty state includes an explicit `Unsaved`
label rather than relying on color.

## Runtime

The page and its initial values render on the server. Editing, sorting the
collection, and saving require browser code.

## Example

```tsx typecheck
import { SettingsField, SettingsPage, SettingsPanelFooter, SettingsSection, TextInput } from "@k2b/ui";
import { createSignal } from "solid-js";

export function ConnectionSettings(props: {
  initialEndpoint: string;
  save: (endpoint: string) => Promise<void>;
}) {
  const [saved, setSaved] = createSignal(props.initialEndpoint);
  const [endpoint, setEndpoint] = createSignal(props.initialEndpoint);
  const [error, setError] = createSignal<string>();
  const [loading, setLoading] = createSignal(false);
  const changed = () => endpoint() !== saved();
  const save = async () => {
    setLoading(true);
    setError(undefined);
    const value = endpoint();
    try {
      await props.save(value);
      setSaved(value);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Save failed");
    } finally {
      setLoading(false);
    }
  };
  return (
    <SettingsPage
      title="Connection settings"
      footer={
        <SettingsPanelFooter
          changeCount={() => changed() ? 1 : 0}
          loading={loading}
          onSave={() => void save()}
          onDiscard={() => { setEndpoint(saved()); setError(undefined); }}
        />
      }
    >
      <SettingsSection title="Service">
        <SettingsField label="Endpoint" description="Public service URL" error={error} changed={changed}>
          {({ describedBy }) => <TextInput aria-label="Endpoint"
            aria-describedby={describedBy()} value={endpoint()} onValueChange={setEndpoint}
            disabled={loading()} />}
        </SettingsField>
      </SettingsSection>
    </SettingsPage>
  );
}
```
