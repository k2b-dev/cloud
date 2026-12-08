import { useDrawer, useMenu } from "../../src/v2/behavior/overlays";

/** A menu and a drawer, closed: what core registers custom properties for when they are made and first opened. */
export function Demo() {
  const menu = useMenu();
  const drawer = useDrawer(() => ({ side: "end" }));
  return (
    <div class="bar">
      <menu.Trigger class="btn" data-testid="menu-trigger">
        Mehr
      </menu.Trigger>
      <menu.Popup class="menu" align="end" sideOffset={4}>
        <menu.Item class="menu__item" value="read" label="Als gelesen markieren">
          Als gelesen markieren
        </menu.Item>
      </menu.Popup>
      <drawer.Trigger class="btn" data-testid="drawer-trigger">
        Ordner
      </drawer.Trigger>
      <drawer.Popup class="dialog" backdrop={{ class: "veil" }}>
        <drawer.Title class="dialog__title">Ordner</drawer.Title>
        <drawer.Close class="btn" data-testid="drawer-close">
          Schließen
        </drawer.Close>
      </drawer.Popup>
    </div>
  );
}
