/**
 * Menu behaviour beyond `useMenu`: submenus, check items and the context menu. Arrows, typeahead, opening a submenu
 * to the side (hover with its safe triangle, ArrowRight, ArrowLeft back), right-click, long press, Shift+F10, Escape,
 * focus return and placement at the pointer are core's. Each level is one core instance; a submenu's instance names
 * its parent, so its trigger is an item of the parent menu. No ui-sdk type crosses this module's exports.
 */

import { Link } from "@k2b/ssr/nav";
import { bindHold, type SlotName } from "@ui-sdk/core";
import { menu as menuPrimitive } from "@ui-sdk/core/menu";
import { menuCheckable, menuContextTrigger } from "@ui-sdk/core/renderer";
import { onCleanup, splitProps } from "solid-js";
import { type Handle, keyed, type Props, part, popupComponent, present, type SlotComponent, slotComponent, usePrimitive } from "./adapter";
import { bindSlot } from "./bind";
import { useCoreBehaviorMessages } from "./core-messages";
import { holdSheetOpen, type OverlayOptions } from "./overlays";
import { mouseRests } from "./resting-mouse";

export type MenuLevelParts = {
  /** Opens the menu. In a submenu it is an item of the parent menu. */
  Trigger: SlotComponent;
  /** The menu with its items; renders only while open. Takes `Placement` props. */
  Popup: SlotComponent;
  /** One action: `value` names it, `label` feeds typeahead, `onSelect` runs it (a Promise keeps the menu open). */
  Item: SlotComponent;
  /** An item that is a link (`href`); core follows it and closes the menu. */
  LinkItem: SlotComponent;
  /**
   * An item that is a link opened in place: `href` and `onNavigate`, rendered as `@k2b/ssr/nav`'s `Link`, so a plain
   * click (or Enter) calls `onNavigate` as a tab or a row does, and a modified click opens a new tab.
   */
  NavLinkItem: SlotComponent;
  /** An item that toggles: `value`, `label`, `checked`, `onCheckedChange`. */
  CheckboxItem: SlotComponent;
  /** One choice among its items: `name` (also what its `GroupLabel` names), `value`, `onValueChange`. */
  RadioGroup: SlotComponent;
  /** An item of a radio group: `group` (the group's name), `value`, `label`, `closeOnSelect`. */
  RadioItem: SlotComponent;
  /** Entries that belong together, labelled by a `GroupLabel` with the same `group` as this `id`. */
  Group: SlotComponent;
  /** The heading of a group or radio group: `group` is the group's `id` or the radio group's `name`. */
  GroupLabel: SlotComponent;
  Separator: SlotComponent;
  /**
   * Makes an element that is already on the page the menu's context area: a right-click or a long press opens the
   * menu at the pointer, Shift+F10 and the context menu key at the element. Core attaches its own listeners, so the
   * area needs no wrapper element and carries `data-k2-context`. While `skip` says so, the area keeps the browser's own
   * menu and no long press. The area takes none of core's open marks: the thing whose menu is open marks itself
   * (`data-menu-open`), since an area may hold many things, and a row's own `data-open` means that it opens something.
   * A level that presents as a sheet decides that when it binds, and opens the sheet from the area itself; a level
   * whose presentation changes binds again as a new level. Returns the function that lets go.
   */
  bindContext: (element: HTMLElement, skip?: () => boolean) => () => void;
  /** Whether the menu's popup is on the page: open, or still closing. */
  shown: () => boolean;
  /** A submenu of this level. Call it in a component under this level's popup. */
  useSubmenu: () => MenuLevelParts;
  /**
   * Receives the choices made in the radio group named `group`, in this menu or its submenus. Core reports every
   * choice to the menu as a whole, also one whose group it does not hold at that moment, where the group's own
   * `onValueChange` is never called and the value stays in core's own memory (#4361); so a choice always arrives
   * here. Returns the function that lets go.
   */
  onChoice: (group: string, choose: (value: string) => void) => () => void;
  /** Closes the whole menu, as choosing an entry does; for a panel that picks something. */
  close: () => void;
  /**
   * Opens or closes the menu from a press of its button without moving the focus: the entries stay where the focus
   * is not, for a menu that leaves the focus in an editor (`Menu keepFocus`). Core's own press opens with the focus on
   * the first entry.
   */
  toggleQuietly: (event: Event) => void;
  /**
   * Opens the menu against another element than its button, with the focus on its first entry: for a host's button
   * that stands in for a button that has left the page (`Menu hosted`). As it closes (Escape, a choice, a press on the
   * backdrop), the focus goes to that element, also where the press never gave it the focus (Safari), unless an entry
   * or the press moved it on purpose. Gives the id of the
   * open menu, for the element to name it (`aria-controls`), and a promise that resolves once it closes.
   */
  openAt: (anchor: HTMLElement) => { menu: string; closed: Promise<void> };
};

/** The receivers of a menu's choices, by the name of their radio group; one for a menu and its submenus. */
type Choices = Map<string, (value: string) => void>;

type MenuHandle = Handle<typeof menuPrimitive>;

/**
 * A slot a feature adds (`checkbox-item`, `radio-group`, `radio-item`): it is not in the primitive's own schema, so
 * its props are named here instead of looked up (k2b-ui gap #4112). `key` gives the props that key the part.
 */
const featurePart =
  (handle: MenuHandle, slot: string, names: readonly string[], key: (own: Props) => Props): SlotComponent =>
  (props) => {
    const [own, element] = splitProps(props, names);
    const slotProps = () => {
      const given = Object.fromEntries(names.map((name) => [name, own[name]]).filter(([, value]) => value !== undefined));
      return { ...given, ...key(own) };
    };
    return part(handle, slot as SlotName<typeof menuPrimitive>, slotProps, element, "div");
  };

let contextAreas = 0;
const focusable =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Core lets a mouse drag a sheet from anything but its controls, and an entry of a menu (a `div` with a menu role) is no
 * control to it: a press on an entry started a drag. Caught while the sheet fades in (reduced motion), that drag put
 * the sheet halfway down, the release landed beside it, and the click closed the menu without choosing (#5312). A
 * mouse's press on an entry so drags nothing; a touch still swipes the sheet away from anywhere (core's touch path).
 */
const entriesHoldStill = (element: HTMLElement) => {
  const doc = element.ownerDocument;
  // the press ends where its release lands, also beside the sheet, or where the browser takes it away
  const ends = ["pointerup", "pointercancel", "lostpointercapture"] as const;
  const free = () => {
    element.removeAttribute("data-drawer-no-drag");
    for (const type of ends) doc.removeEventListener(type, free, true);
  };
  const press = (event: PointerEvent) => {
    free();
    const entry = event.pointerType !== "touch" && event.target instanceof Element && event.target.closest('[role^="menuitem"]');
    if (!entry) return;
    element.setAttribute("data-drawer-no-drag", "");
    for (const type of ends) doc.addEventListener(type, free, true);
  };
  element.addEventListener("pointerdown", press, { capture: true });
  // a menu that closes while pressed (a key, a deed elsewhere) holds nothing
  const closing = new MutationObserver(() => {
    if (element.hasAttribute("data-closed") || element.hidden) free();
  });
  closing.observe(element, { attributes: true, attributeFilter: ["data-closed", "hidden"] });
  onCleanup(() => {
    element.removeEventListener("pointerdown", press, { capture: true });
    closing.disconnect();
    free();
  });
};

/**
 * Core takes the choice away as the mouse leaves the menu. A menu that moves away under a mouse at rest is left by it
 * too, and the choice of the arrow keys stays (#7205). A choice the mouse made goes with it, also when its own movement
 * closed a submenu and so moved the menu. A `pointerleave` cannot be cancelled, so it ends before core.
 */
const choiceStays = (element: HTMLElement) => {
  /** The entry the mouse moved to last. Once the focus left it, a key chooses, also where it comes back to it. */
  let hovered: Element | null = null;
  const move = (event: PointerEvent) => {
    if (event.target instanceof Element && !mouseRests(event)) hovered = event.target.closest('[role^="menuitem"]') ?? hovered;
  };
  const blur = (event: FocusEvent) => {
    if (event.target === hovered) hovered = null;
  };
  const leave = (event: PointerEvent) => {
    if (event.target === element && !hovered?.hasAttribute("data-highlighted") && mouseRests(event)) event.stopImmediatePropagation();
  };
  element.addEventListener("pointermove", move, true);
  element.addEventListener("focusout", blur, true);
  element.addEventListener("pointerleave", leave, true);
};

/**
 * A context area of a menu that presents as a sheet. Core keeps every menu opened from a context area a popover,
 * whatever the menu asks for (vercel-labs/ui#1947); a menu opened without a trigger presents as it asks. So the area
 * opens the menu itself, on the browser's context menu event, on Shift+F10 and the context menu key (Safari fires no
 * context menu event for them), and on core's own long press (iOS fires none for it either). It never binds core's
 * context slot: its key would make the menu a context menu again.
 */
const bindSheetContext = (handle: MenuHandle, element: HTMLElement, skip?: () => boolean) => {
  // one open at a time: a long press may also bring the browser's own context menu event, and a key its event after it
  let shown: Promise<unknown> | undefined;
  // the focus comes back to the thing as the menu closes, also when a finger opened it and nothing had the focus:
  // the area itself, else its first control (`finalFocus` reads the open's payload)
  const opener = () => (element.matches(focusable) ? element : (element.querySelector<HTMLElement>(focusable) ?? undefined));
  const open = (event: Event, by: "keyboard" | "pointer" | "touch") => {
    if (skip?.() || shown || handle.api.isOpen()) return;
    const done = handle.api.show({ event, by, focus: by === "keyboard" ? "first" : "popup", payload: opener() }).finally(() => {
      if (shown === done) shown = undefined;
    });
    shown = done;
  };
  const key = (event: KeyboardEvent) => {
    if (skip?.() || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
    // the browser's own context menu stays shut; where it still sends its event, the open menu leaves it be
    event.preventDefault();
    open(event, "keyboard");
  };
  element.addEventListener("keydown", key);
  const menu = (event: MouseEvent) => {
    if (skip?.()) return;
    event.preventDefault();
    const pointer = event instanceof PointerEvent ? event.pointerType : "mouse";
    // as core tells them apart: Shift+F10 and the menu key come without the secondary button
    const keyboard = event.button !== 2 && !event.ctrlKey && pointer !== "touch" && pointer !== "pen";
    open(event, keyboard ? "keyboard" : pointer === "touch" ? "touch" : "pointer");
  };
  element.addEventListener("contextmenu", menu);
  const unhold = bindHold(element, {
    keys: [],
    disabled: () => skip?.() ?? false,
    onPress: ({ input }) => input === "touch",
    onHold: ({ event }) => open(event, "touch"),
  });
  return () => {
    element.removeEventListener("keydown", key);
    element.removeEventListener("contextmenu", menu);
    unhold();
  };
};

const levelParts = (
  handle: MenuHandle,
  choices: Choices,
  sheet: () => boolean = () => false,
  // a second right-click moves the open menu to a new place, and its submenus with it
  anchor: () => unknown = () => handle.api.anchor(),
): MenuLevelParts => {
  handle.instance.use(menuCheckable);
  // Core returns the focus to the element that had it as the menu opened, else to the menu's button. Opened by
  // `openAt`, the element it opened against is the open's payload (each open sets its own) and the focus goes there.
  const opener = () => {
    const anchor = handle.api.getPayload();
    return anchor instanceof HTMLElement ? anchor : undefined;
  };
  const Content = popupComponent(handle, "content", () => ({ finalFocus: opener }), anchor);
  return {
    Trigger: slotComponent(handle, "trigger", "button"),
    Popup: (props) => (
      <Content
        {...props}
        ref={(element: HTMLElement) => {
          holdSheetOpen(element);
          entriesHoldStill(element);
          choiceStays(element);
          props.ref?.(element);
        }}
      />
    ),
    Item: slotComponent(handle, "item", "div"),
    LinkItem: slotComponent(handle, "item", "a"),
    NavLinkItem: slotComponent(handle, "item", Link),
    CheckboxItem: featurePart(
      handle,
      "checkbox-item",
      ["value", "label", "checked", "disabled", "onCheckedChange", "closeOnSelect"],
      (own) => keyed(handle, String(own.value)),
    ),
    // a radio group's key is its name, and an item's key holds its group, since two groups may share values
    RadioGroup: featurePart(handle, "radio-group", ["name", "value", "onValueChange"], (own) => ({ id: own.name })),
    RadioItem: featurePart(handle, "radio-item", ["group", "value", "label", "disabled", "closeOnSelect"], (own) => ({
      id: `${String(own.group)}-${String(own.value)}`,
    })),
    Group: slotComponent(handle, "group", "div"),
    GroupLabel: slotComponent(handle, "group-label", "div"),
    Separator: slotComponent(handle, "separator", "div"),
    bindContext: (element, skip) => {
      if (sheet()) {
        element.setAttribute("data-k2-context", "");
        const unbind = bindSheetContext(handle, element, skip);
        return () => {
          unbind();
          element.removeAttribute("data-k2-context");
        };
      }
      handle.instance.use(menuContextTrigger);
      contextAreas += 1;
      // core reads `disabled` when the event comes, so a getter answers for the thing pressed now
      const props = {
        id: `k2-context-${contextAreas}`,
        get disabled() {
          return skip?.() ?? false;
        },
      };
      // marked, so a table around it leaves its presses to it (`RowsMenu`)
      element.setAttribute("data-k2-context", "");
      const unbind = bindSlot(handle, "context-trigger", props, element, ["data-open", "data-closed", "data-disabled"]);
      return () => {
        unbind();
        element.removeAttribute("data-k2-context");
      };
    },
    shown: present(handle, "content"),
    useSubmenu: () =>
      levelParts(
        usePrimitive(menuPrimitive, () => ({ parent: handle.api })),
        choices,
        undefined,
        anchor,
      ),
    onChoice: (group, choose) => {
      choices.set(group, choose);
      return () => {
        if (choices.get(group) === choose) choices.delete(group);
      };
    },
    close: () => handle.api.action(undefined),
    toggleQuietly: (event) => {
      if (handle.api.isOpen()) handle.api.hide({ reason: "trigger-press", event, focus: false });
      // opened as by hovering: core's popup then places no focus of its own either (a touch would focus the menu)
      else handle.api.show({ focus: "none", event, by: "hover", reason: "trigger-press" });
    },
    openAt: (anchor) => {
      const closed = handle.api.show({ anchor, payload: anchor, by: "keyboard", reason: "imperative" }).then(({ reason }) => {
        // Core leaves the focus where a press beside the menu puts it, and a press on the sheet's backdrop puts it
        // nowhere (or in the menu, which is on its way out): then it goes to the element the menu opened against, as on
        // every other close. A press that focuses something (a field beside a popover) keeps it.
        if (reason === "outside-press")
          setTimeout(() => {
            const active = document.activeElement;
            if (!active || active === document.body || active.closest('[role="menu"]')) anchor.focus();
          });
      });
      // the id core gives the menu, which its own button names while it is open
      return { menu: `${handle.api.id}-content`, closed };
    },
  };
};

/** A menu with submenus, check items and an optional context area. */
export function useMenuLevels(
  options: () => OverlayOptions & {
    /** `sheet`: from the bottom of the screen, a submenu shows in its parent's place; `popover` by default. */
    presentation?: "popover" | "sheet";
    /** `false`: a press beside the menu reaches what it hits (and closes the menu); core's `"pointer"` by default. */
    modal?: boolean;
  } = () => ({}),
): MenuLevelParts {
  // A pending item announces that it is waiting; core's own text is English only.
  const t = useCoreBehaviorMessages();
  const choices: Choices = new Map();
  // every choice of the menu and its submenus, with the name of its group (core's details carry it)
  const onValueChange = (value: string, details: { group?: unknown }) => {
    if (typeof details.group === "string") choices.get(details.group)?.(value);
  };
  return levelParts(
    usePrimitive(menuPrimitive, () => ({ ...options(), pendingAnnouncement: t().loading, onValueChange })),
    choices,
    () => options().presentation === "sheet",
  );
}
