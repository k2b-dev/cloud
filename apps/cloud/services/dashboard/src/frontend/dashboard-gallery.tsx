import type { DashboardWidgetSize } from "@k2b/cloud/contracts";
import { BoardSizes, Button, Chip, Dialog, Empty, Illustration, Input, List, Row, Section, Text, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { type DashboardCatalogWidget, hasWidgetSettings } from "../shared";
import { dashboardMessages } from "./messages";
import { iconName } from "./widget-body";

export type DashboardGalleryChoice = { key: string; size: DashboardWidgetSize };

const normalize = (value: string) => value.toLocaleLowerCase().trim();

/** One widget the person may add: its mark in the app's colour, name, app and purpose, its size and "Hinzufügen". */
const GalleryRow = (props: { widget: DashboardCatalogWidget; onBoard: boolean; onAdd: (size: DashboardWidgetSize) => void }) => {
  const locale = useLocale();
  const t = () => dashboardMessages.resolve([locale()]).t;
  const [size, setSize] = createSignal(props.widget.defaultSize);
  // a widget with settings can stand on the board more than once, each entry with its own settings
  const taken = () => props.onBoard && !hasWidgetSettings(props.widget);
  return (
    <Row
      mark={{ icon: iconName(props.widget.appIcon) ?? "layout-dashboard", color: props.widget.appAccent }}
      lines={[props.widget.title, `${props.widget.appName} · ${props.widget.description}`]}
      end={
        <Show
          when={!taken()}
          fallback={
            <Chip icon="check" status="ok" quiet>
              {t().onBoard}
            </Chip>
          }
        >
          <Show when={props.widget.sizes.length > 1}>
            <BoardSizes label={t().sizeFor({ name: props.widget.title })} value={size()} offered={props.widget.sizes} onChange={setSize} />
          </Show>
          <Button icon="plus" label={t().addNamed({ name: props.widget.title })} onClick={() => props.onAdd(size())}>
            {t().add}
          </Button>
        </Show>
      }
    />
  );
};

/**
 * The widget gallery: a search, the widgets suggested for this person that are not on the board yet, then every
 * other widget. Only widgets the person may use stand here; "Hinzufügen" puts one on the board in the chosen size.
 */
export function DashboardGallery(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalog: readonly DashboardCatalogWidget[];
  onBoard: ReadonlySet<string>;
  onAdd: (choice: DashboardGalleryChoice) => void;
}) {
  const locale = useLocale();
  const t = () => dashboardMessages.resolve([locale()]).t;
  const [query, setQuery] = createSignal("");
  const matches = createMemo(() => {
    const words = normalize(query());
    return props.catalog.filter((widget) => !words || normalize(`${widget.title} ${widget.description} ${widget.appName}`).includes(words));
  });
  const suggested = createMemo(() => (query().trim() ? [] : matches().filter((widget) => widget.suggest)));
  const others = createMemo(() => {
    const shown = new Set(suggested().map((widget) => widget.key));
    return matches().filter((widget) => !shown.has(widget.key));
  });
  const row = (widget: DashboardCatalogWidget) => (
    <GalleryRow widget={widget} onBoard={props.onBoard.has(widget.key)} onAdd={(size) => props.onAdd({ key: widget.key, size })} />
  );
  return (
    <Dialog title={t().addWidget} open={props.open} onOpenChange={props.onOpenChange} foot={<Button closes>{t().close}</Button>}>
      <Text type="meta">{t().galleryDescription}</Text>
      <Input type="search" icon="search" label={t().searchWidgets} placeholder={t().searchWidgets} value={query()} onInput={setQuery} />
      <Show when={props.catalog.length > 0} fallback={<Empty illustration={<Illustration name="welcome" />} text={t().noWidgets} />}>
        <Show
          when={matches().length > 0}
          fallback={<Empty illustration={<Illustration name="search" />} text={t().noMatch({ query: query().trim() })} />}
        >
          <Show when={suggested().length > 0}>
            <Section title={t().suggestedForYou}>
              <List>
                <For each={suggested()}>{row}</For>
              </List>
            </Section>
          </Show>
          <Show when={others().length > 0}>
            <Section title={t().allWidgets}>
              <List>
                <For each={others()}>{row}</For>
              </List>
            </Section>
          </Show>
        </Show>
      </Show>
    </Dialog>
  );
}
