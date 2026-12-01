import { type AppWorkspaceSidebarSwitcherProps, useLocale } from "@k2b/ui";
import type { MenuEntry } from "@k2b/ui/v2";
import { type Accessor, createSignal } from "solid-js";
import { apiClient } from "../../../api/client";
import { BASES_PAGE_PATH, BASES_PER_PAGE } from "../overview/bases-query";
import { baseSign } from "./base-sign";
import { frameMessages } from "./messages";

type BaseChoice = { id: string; name: string; icon?: string | null; color?: string | null };

export type BaseSwitch = {
  /** Reads the bases this person can open, once: when a pointer or the focus first reaches the switcher. */
  load: () => Promise<void>;
  /** The switcher's menu: the bases (this one ticked), all bases and a new one, then `ways`, the base's own ways. */
  entries: (ways: readonly MenuEntry[]) => MenuEntry[];
  /** The same switcher at the top of the phone's menu, where the sidebar is away. */
  phone: Accessor<AppWorkspaceSidebarSwitcherProps>;
};

const home = (id: string) => `/app/grids/${id}`;
const NEW_BASE = `${BASES_PAGE_PATH}?new=blank`;

/**
 * The base switcher of the v2 frame (mockup `cloud-dev/w4-grids-home` v3, `p-home`: "Werkstatt ⇅" at the top of the
 * sidebar). The page knows only its own base; the others come from the bases API, with its own access check, when the
 * switcher is first reached, so the first view reads nothing more. One page of the overview's size: whoever has more
 * reaches the rest through "All bases", which then says how many there are.
 */
export function createBaseSwitch(base: BaseChoice): BaseSwitch {
  const locale = useLocale();
  const t = () => frameMessages.resolve([locale()]).t;
  const [list, setList] = createSignal<{ items: BaseChoice[]; total: number }>();
  const [failed, setFailed] = createSignal(false);
  let pending: Promise<void> | undefined;

  const load = (): Promise<void> => {
    if (list()) return Promise.resolve();
    pending ??= (async () => {
      setFailed(false);
      try {
        const response = await apiClient.bases.$get({ query: { limit: String(BASES_PER_PAGE) } });
        if (!response.ok) throw new Error(`bases answered ${response.status}`);
        const payload = await response.json();
        if (!("items" in payload)) throw new Error("bases answered without items");
        const items = payload.items.map(({ id, name, icon, color }) => ({ id, name, icon, color }));
        // the open base is always among them, also when it is not on the first page
        setList({ items: items.some((item) => item.id === base.id) ? items : [base, ...items], total: payload.total });
      } catch {
        setFailed(true);
      } finally {
        pending = undefined;
      }
    })();
    return pending;
  };

  const bases = () => list()?.items ?? [base];
  const more = () => {
    const loaded = list();
    return loaded && loaded.total > loaded.items.length ? loaded.total.toLocaleString(locale()) : undefined;
  };

  const entries = (ways: readonly MenuEntry[]): MenuEntry[] => [
    {
      title: t().bases,
      choice: base.id,
      onChoose: (id) => {
        if (id !== base.id) window.location.assign(home(id));
      },
      items: bases().map((each) => ({ label: each.name, icon: baseSign(each).icon, value: each.id })),
    },
    // until the others are there, the open base stands alone, with what keeps the rest
    ...(list()
      ? []
      : failed()
        ? [
            { label: t().basesFailed, icon: "alert-circle", disabled: true },
            { label: t().retry, icon: "refresh", onClick: load },
          ]
        : [{ label: t().loadingBases, icon: "loader-2", disabled: true }]),
    "separator",
    { label: t().allBases, icon: "layout-grid", href: BASES_PAGE_PATH, ...(more() ? { meta: more() } : {}) },
    { label: t().newBase, icon: "plus", href: NEW_BASE },
    "separator",
    ...ways,
  ];

  const phone = (): AppWorkspaceSidebarSwitcherProps => {
    const sign = baseSign(base);
    return {
      currentId: base.id,
      label: base.name,
      icon: `ti ti-${sign.icon}`,
      ...(sign.color ? { color: sign.color } : {}),
      switchLabel: t().switchBasePurpose,
      options: list()?.items.map((each) => {
        const own = baseSign(each);
        return {
          id: each.id,
          label: each.name,
          icon: `ti ti-${own.icon}`,
          ...(own.color ? { color: own.color } : {}),
          href: home(each.id),
        };
      }),
      ...(failed() ? { error: t().basesFailed } : {}),
      onLoad: () => void load(),
      actions: [
        { id: "all", label: t().allBases, icon: "ti ti-layout-grid", href: BASES_PAGE_PATH },
        { id: "new", label: t().newBase, icon: "ti ti-plus", href: NEW_BASE },
      ],
    };
  };

  return { load, entries, phone };
}
