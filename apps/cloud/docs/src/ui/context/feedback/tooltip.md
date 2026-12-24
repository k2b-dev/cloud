# Tooltip

`Tooltip` adds a concise, non-interactive hint to an existing control. It opens for pointer hover and visible keyboard focus and keeps the surface inside the viewport.
Pressing the target with a pointer, Space or Enter dismisses its hint and cancels a pending hint. It can open again after the pointer or focus leaves the target.
Escape dismisses an open tooltip before an enclosing panel or dialog closes.

## Use Tooltip

Use it to explain an icon-only or unfamiliar control. Icon-only controls get
one automatically: `IconButton`, `IconButtonLink`, and an `iconOnly`
`Dropdown.Trigger` show their `label` as the tooltip unless you pass your own
`tooltip` or `tooltip={false}`. A `title` passed to one of them becomes the
tooltip text instead of a native browser title.

Keep essential instructions and validation messages visible in the page. Use a
[`HoverCard`](/en/ui/feedback/hover-card) for richer details, such as stages
or rows of facts, and a popover or dialog when the content contains links,
buttons, or other interaction.

## Import

```tsx
import {
  IconButton,
  Tooltip,
  type TooltipPlacement,
} from "@k2b/ui";
```

## Contracts

Buttons expose tooltip properties directly:

| Property | Type | Default | Purpose |
| --- | --- | --- | --- |
| `tooltip` | `JSX.Element \| false` | none; `label` on icon-only controls | Supplies the non-interactive hint. `false` omits it. |
| `tooltipPlacement` | `"top" \| "bottom" \| "left" \| "right"` | `"top"` | Requests the preferred side. |
| `tooltipDelay` | `number` | `250` | Sets the open delay in milliseconds; `0` opens and closes immediately, without a fade animation. |

Use `Tooltip.Anchor` as an explicit wrapper for non-button content. It accepts
`content`, `placement`, `delay`, `disabled`, and ordinary span attributes. Use
`Tooltip.Trigger` only for a specialized native button that does not use the
shared `Button` components. Neither contract searches or rewrites descendant
DOM. An icon-only control inside a `Tooltip.Anchor` leaves the hint to the
anchor, so one target never shows two tooltips.

The low-level `Tooltip` serves a component that already owns its target
element: pass `target`, `content`, and optionally `placement`, `delay`, and
`disabled`. When a container holds keyboard focus instead of the target, as a
tree item does around its row, pass that container as `focusTarget`: its own
visible focus opens the hint, which stays positioned at `target`.

Placement is a preference. The surface flips to the opposite side when the requested side does not fit and clamps to the viewport.

## Accessibility

The target receives `aria-describedby` after mount, unless the tooltip only repeats the target's `aria-label`, as a default icon-control tooltip does. With `focusTarget`, the description goes to that container, and a container without an `aria-label` also takes none when the target's text already holds the hint; when the container encloses the surface, the surface is hidden from its name. Keep the control's own accessible name; a tooltip description does not replace `aria-label`.

Tooltips open on hover and on visible focus, as from the keyboard. Focus without a focus ring, such as after a click or tap or when a closing menu or dialog returns it to a pointer user, opens no hint. Escape dismisses the current hint. Pointer down, pointer leave, focus out, scrolling, and resizing also close it. Touch input never opens a tooltip; on touch devices the label stays the accessible name.

Keep content short and non-interactive. The tooltip follows the light or dark theme of its surface. Do not communicate required state through a tooltip alone.

## Runtime

The target and tooltip surface render on the server. Icon-only controls with a
text tooltip also render it as a native `title`, the hint of a page that has no
browser code. On mount, the component removes that `title` and attaches
`aria-describedby` to the explicitly owned target. Browser code opens the
Popover API surface, positions it, and handles dismissal.

Long content wraps within the maximum tooltip width. Keep hints concise.

## Example

```tsx
<IconButton label="Settings" tooltip="Application settings">
  <i class="ti ti-settings" aria-hidden="true" />
</IconButton>

<Tooltip.Anchor
  placement="bottom"
  content="This longer explanation wraps and remains inside the viewport."
>
  <span tabindex="0">Focus or hover</span>
</Tooltip.Anchor>
```
