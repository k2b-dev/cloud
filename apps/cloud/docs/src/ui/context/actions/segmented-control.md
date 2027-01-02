# SegmentedControl

`SegmentedControl` selects one value from a short, fixed set of mutually exclusive modes. The parent owns the current value and its effect on the view.

## Use SegmentedControl

Use it for a view or mode switch where every option can remain visible. The control is as wide as its options, and each option is as wide as its label and icon with the normal padding, so a long label is never squeezed against its edge. Set `stretch` where the control should fill its available width, such as a switch across a phone sheet; every option then gets the width of its label first, and the options share the rest equally.

Use `Select` when the list is long, labels need more space, or the control represents an ordinary form field.

Every value has to be readable on a phone, in every language: a value too long for its place ends with "…", and a phone shows no tooltip. Five values of one or two words are usually too wide at 390 px; use `Select` for them.

## Import

```tsx
import {
  SegmentedControl,
  type SegmentOption,
} from "@k2b/ui";
```

## Options and state

`SegmentedControl` is generic over a string union. `options` contain `value`, `label`, an optional Tabler `icon`, and an optional `title`, a hint on hover such as the option's name where a narrow place shows only its icon. The controlled `value` accessor must match one option, and `onValueChange` receives the selected value.

Use `disabled` for the whole group. Set an option's `disabled` property to skip it during keyboard navigation. `ariaLabel` names the group and defaults to `"Options"`.

Keep the option set short. Each option should describe the same dimension, such as List, Board, or Calendar.

The options sit on a quiet grey track without an edge. The chosen option is raised on it in white with a small shadow, the one control that casts one (see [Layers and shadows](/en/ui/surfaces/elevation#island-or-flat)); in dark mode it is lighter than the track, and its text is the brightest. Every other option is quiet and takes a light tint under the pointer. The look is the same in every app and in `@k2b/ui/v2`, and a menu's row of choices has it too. An app's color never tints it.

The control is as high as the field beside it, 36 px, and with `size="sm"` as high as a button, 32 px. On a touch screen and in a [touch app](/en/ui/layout/mobile-shell) it is 44 px high in both sizes, so every option takes a finger on at least 44 × 44 px, also inside a container that cuts its content. No option moves or changes its width.

After a choice with a press, a tap or a key, the white field glides from the old option to the new one and changes its width on the way, within 180 ms (`--k2b-motion-base`, `--k2b-ease-rise`); the words change color in the same time. A second choice during the glide starts from where the field is. The value counts at once, so the content below never waits. Nothing moves when the page opens, its width changes, a font arrives or the program sets the value alone. An application that takes more than a second to set the chosen value shows it at once, without the glide. With reduced motion, and in forced colors, the field stands at the new option at once. `@k2b/ui/v2`'s `SegmentedControl`, a named group of pressed icon buttons in a head, the board's tile sizes, a menu's row of choices and the balance chart's choice of view glide the same way. A link that loads another page does not have to.

Where the options do not fit, the widest labels give way first. A cut label ends with "…", and a tooltip shows it in full. Prefer short labels: a phone shows no tooltip. Keyboard focus is a 2 px blue ring around the option, plum in an AI [primary scope](../primary-scope).

If you have to draw the same control yourself, for example with native radios that a form sends, read the look from the custom properties `--k2-seg-*` on the `.k2b-ui` or `.k2-ui` scope instead of copying values. `--k2-seg-shadow` belongs to the chosen option only. For the same glide, pass `segmentedGlide` from `@k2b/ui` as the `ref` of your track:

```tsx
<fieldset ref={segmentedGlide} class="account-kind">
```

The track's direct children are the values. The chosen one is marked with `aria-checked`, `aria-pressed`, `aria-current` or a checked radio inside it.

## API reference

```ts
type SegmentOption<T extends string = string> = {
  value: T; label: JSX.Element; icon?: string; title?: string; disabled?: boolean;
};

type SegmentedControlProps<T extends string = string> = {
  options: readonly SegmentOption<T>[]; value: T | (() => T); onValueChange: (value: T) => void;
  disabled?: boolean; ariaLabel?: string; label?: string; size?: "sm" | "md"; stretch?: boolean; class?: string;
};
```

`size` defaults to `"md"`; `disabled` and `stretch` default to false. `ariaLabel` defaults to the localized Options label.

## Accessibility

The component renders a horizontal radio group. Only the selected option is in the tab order.

Arrow keys move and select with wrapping. Home and End select the first and last enabled options. Focus follows the new selection. Icons do not replace option labels. In forced colors the track has a line and the chosen option takes the system's selection colors.

## Runtime

Selection and focus movement require browser code.

## Example

```tsx
type View = "list" | "board" | "calendar";
const [view, setView] = createSignal<View>("board");

<SegmentedControl<View>
  ariaLabel="Workspace view"
  options={[
    { value: "list", label: "List", icon: "ti ti-list" },
    { value: "board", label: "Board", icon: "ti ti-layout-board" },
    {
      value: "calendar",
      label: "Calendar",
      icon: "ti ti-calendar",
    },
  ]}
  value={view}
  onValueChange={setView}
/>;
```
