import { createSignal, For, type JSX } from "solid-js";
import Chart from "../content/Chart";
import { Button } from "../v2/button";
import { Tabs } from "../v2/components";
import { Menu } from "../v2/menu";
import { Disclosure } from "../v2/structure";
import { useToast } from "../v2/toast";
import { elementHost, emit, german } from "./host";

export function menuElement() {
  return class extends elementHost() {
    override view() {
      const items = this.items.filter((el) => el instanceof HTMLButtonElement || el instanceof HTMLAnchorElement);
      return (
        <Menu
          disabled={this.hasAttribute("disabled")}
          items={items.map((el) => ({
            label: el.textContent.trim(),
            disabled: el.hasAttribute("disabled"),
            danger: el.hasAttribute("data-danger"),
            href: el.getAttribute("href") ?? undefined,
            onClick: () => {
              if (el instanceof HTMLButtonElement) el.click();
              emit(this, "select", el.getAttribute("value") ?? el.textContent.trim());
            },
          }))}
        >
          {this.label || (german(this) ? "Aktionen" : "Actions")}
        </Menu>
      );
    }
  };
}

export function tabsElement() {
  return class extends elementHost() {
    override view() {
      const sections = this.items.filter((el) => el.tagName === "SECTION");
      const [current, select] = createSignal(
        Math.max(
          0,
          sections.findIndex((el) => el.id === this.getAttribute("value")),
        ),
      );
      return (
        <>
          <Tabs
            label={this.label || (german(this) ? "Ansichten" : "Views")}
            items={sections.map((el, i) => ({
              label: el.title || el.id || String(i + 1),
              current: i === current(),
              onClick: () => {
                select(i);
                emit(this, "change", el.id || i);
              },
            }))}
          />
          <For each={sections}>{(el, index) => <div hidden={index() !== current()}>{el}</div>}</For>
        </>
      );
    }
  };
}
export function disclosureElement() {
  return class extends elementHost() {
    override view() {
      const [open, set] = createSignal(this.hasAttribute("open"));
      return (
        <Disclosure
          title={this.label}
          open={open()}
          onOpenChange={(v) => {
            set(v);
            emit(this, "toggle", v);
          }}
        >
          {this.source}
        </Disclosure>
      );
    }
  };
}
export function copyElement() {
  return class extends elementHost() {
    override view() {
      const toast = useToast(),
        de = german(this);
      const copy = async () => {
        const text = this.getAttribute("value") ?? this.text;
        try {
          await navigator.clipboard.writeText(text);
          toast(de ? "Kopiert" : "Copied", { status: "ok" });
          emit(this, "copy", text);
        } catch {
          const field = document.createElement("textarea");
          field.readOnly = true;
          field.value = text;
          field.setAttribute("aria-label", de ? "Manuell kopieren" : "Copy manually");
          this.querySelector("textarea")?.remove();
          this.append(field);
          field.select();
          toast(de ? "Bitte manuell kopieren." : "Please copy manually.", { status: "bad" });
          emit(this, "copy-error", text);
        }
      };
      return (
        <Button icon="copy" disabled={this.hasAttribute("disabled")} onClick={copy}>
          {this.text || this.label || (de ? "Kopieren" : "Copy")}
        </Button>
      );
    }
  };
}

export type ChartPoint = { label: string; value: number };
function points(input: unknown): ChartPoint[] {
  if (!Array.isArray(input)) throw new TypeError("Expected an array of chart points");
  return input.map((item: unknown) => {
    if (
      !item ||
      typeof item !== "object" ||
      !("label" in item) ||
      typeof item.label !== "string" ||
      !("value" in item) ||
      typeof item.value !== "number" ||
      !Number.isFinite(item.value)
    )
      throw new TypeError("Expected {label, value}");
    return { label: item.label, value: item.value };
  });
}
export function chartElement() {
  return class extends elementHost() {
    series?: ChartPoint[];
    override connectedCallback() {
      if (Object.hasOwn(this, "data")) {
        const data = this.data;
        Reflect.deleteProperty(this, "data");
        this.data = data;
      }
      super.connectedCallback();
    }
    override attributeChangedCallback(name?: string) {
      if (name === "data") this.series = undefined;
      super.attributeChangedCallback();
    }
    get data(): ChartPoint[] {
      return this.series ?? points(JSON.parse(this.getAttribute("data") ?? "[]"));
    }
    set data(value: ChartPoint[]) {
      this.series = points(value);
      this.schedule();
    }
    override view() {
      const data = this.data,
        kind = this.getAttribute("kind") ?? "bar";
      if (!data.length) return german(this) ? "Keine Daten" : "No data";
      const draw = (): JSX.Element => {
        switch (kind) {
          case "bar":
            return <Chart kind="bar" data={data} />;
          case "donut":
            return <Chart kind="donut" data={data} />;
          case "line":
            return <Chart kind="line" series={[{ data: data.map((p, x) => ({ x, y: p.value })) }]} />;
          default:
            throw new TypeError("Unknown chart kind");
        }
      };
      return (
        <div class="k2b-ui" role="group" aria-label={this.label || data.map((p) => p.label + ": " + p.value).join(", ")}>
          {draw()}
        </div>
      );
    }
  };
}
