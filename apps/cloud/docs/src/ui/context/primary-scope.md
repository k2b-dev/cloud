# Primary scope

Set `data-k2b-primary="ai"` on a UI root or a subtree to use plum for its
primary actions, selection, links, and focus indicators. The surrounding UI
keeps its default blue primary colour.

```tsx
<main class="k2b-ui">
  <Button>Blue action</Button>
  <section data-k2b-primary="ai">
    <Button>Plum action</Button>
    <Switch label="Suggest a next step" value={enabled()} onValueChange={setEnabled} />
  </section>
</main>
```

Use this scope when an entire area represents AI work. For an individual AI
suggestion in an otherwise ordinary area, use the component's AI variant.

A filled button inside a nested plum scope is the assistant's own action, such
as "Edit" in a Code project's head. The plum already says it is the assistant,
so its words are the verb alone; its `label` may name the assistant after the
verb ("Edit with Gustav") for assistive technology. It has its own role and
stands beside the page's one primary action. `describeV2` counts each role per surface: two blue primaries
or two plum actions on one page are a finding. On a page that is plum as a
whole, the scope is the root, so it keeps one primary action.

## Light and dark

The scope follows the UI theme. Light primary fills use `#8e1b6f` and white
labels. Dark primary fills use `#b7408f` and white labels, while primary text
uses `#f0abdc`. Selected surfaces use the existing AI surface token in each theme.
Use the site theme switch to compare light and dark in the demo below,
including selection, hover, focus, switches, and sliders. Light hover uses a
subtler plum surface than selection; dark hover keeps the neutral UI surface.

## Nested surfaces

Nested `.k2b-ui` roots keep the primary scope in their own theme: a nested root
without `data-theme` is light, and its plum matches its light surfaces. Menus, dialogs, and floating
windows opened from the scoped area inherit it too. Each dialog level follows
its own opener; closing a nested level restores the previous level’s scope.
Keep the trigger inside the scope; programmatic opens use the currently focused
UI area. Notifications share one rail, with each toast retaining its source’s
scope, so blue and plum notifications can appear together.

A dialog with a purpose outside the AI task, such as a session warning, uses
`dialogCore.open(render, { primary: "blue" })`. Its actions, selection, and
focus then use the normal blue palette, including inside an AI document.
`primary: "ai"` explicitly chooses the AI palette; leaving `primary` out keeps
the opener's scope. Each stacked level restores its own palette when it returns.

The scope remaps the action, hover, selected, focus, link, row selection,
and workspace selection roles. It also updates text selection and inset focus
fills. Informational notices, default tags and choice pills, running status
badges, uncoloured timeline entries, and calendar dots also follow the scope.
Warning, error, and success colours retain their meaning. The person's own chat
message stays neutral grey in every scope.

Explicit object colours stay unchanged: file-type and avatar colours, colour
choices and presence colours, `tint-blue`,
`data-tone="blue"`, explicit blue calendar/timeline colours, chart series and data bars, syntax
colours, and the map’s location marker (`--k2b-map-me`).
An explicitly blue calendar event keeps its blue edge, and a chart keeps its
series and inspection markers when focus enters it. Their focus indicators
follow the primary scope.
