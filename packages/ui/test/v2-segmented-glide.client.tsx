import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import { Dropdown } from "../src/actions/Dropdown";
import { SegmentedControl as V1 } from "../src/actions/SegmentedControl";
import { segmentedGlide } from "../src/internal/segmented-glide";
import { Bar, type BoardSize, BoardSizes, Button, IconInput, Tools, SegmentedControl as V2 } from "../src/v2";

// Every place of @k2b/ui that draws a segmented control, for the glide of its field (segmented-glide.browser.test.ts).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** What the person asked for, on the controls whose application answers by itself. */
    __k2GlideAsked?: string;
    /** The answer of that application: the value it shows. */
    __k2GlideShow: (value: string) => void;
  }
}

const views = [
  { value: "day", label: "Day" },
  { value: "week", label: "Work week" },
  { value: "month", label: "Month" },
];
const keep = (first: string) => {
  const [value, setValue] = createSignal(first);
  return [value, setValue] as const;
};

const Glides = () => {
  const [words, setWords] = keep("day");
  const [wide, setWide] = keep("day");
  const [icons, setIcons] = keep("left");
  const [link, setLink] = keep("day");
  const [old, setOld] = keep("day");
  const [tool, setTool] = keep("list");
  const [size, setSize] = createSignal<BoardSize>("small");
  const [order, setOrder] = keep("new");
  const [tile, setTile] = keep("one");
  const [asked, setAsked] = keep("day");
  window.__k2GlideShow = setAsked;
  return (
    <>
      <div class="k2-ui">
        <div data-cell="v2">
          <V2 label="Words" options={views} value={words()} onChange={setWords} />
        </div>
        <div data-cell="wide">
          <V2 label="Wide" wide options={views} value={wide()} onChange={setWide} />
        </div>
        <div data-cell="icons">
          <V2
            label="Icons"
            compact
            value={icons()}
            onChange={setIcons}
            options={[
              { value: "left", label: "Left", icon: "align-left", iconOnly: true },
              { value: "center", label: "Center", icon: "align-center", iconOnly: true },
              { value: "right", label: "Right", icon: "align-right", iconOnly: true },
            ]}
          />
        </div>
        <div data-cell="link">
          <V2
            label="Addresses"
            value={link()}
            options={views.map((view) => ({
              ...view,
              href: `?view=${view.value}`,
              // the application moves the page itself, without loading it anew
              onNavigate: () => void setLink(view.value),
            }))}
          />
        </div>
        <div data-cell="tools">
          <Bar
            start="Projects"
            end={
              <Tools label="Layout">
                <For each={["list", "grid"]}>
                  {(value) => (
                    <Button
                      icon={value === "list" ? "list" : "layout-grid"}
                      label={value}
                      variant="ghost"
                      pressed={tool() === value}
                      // a press on the pressed button switches it off
                      onClick={() => setTool(tool() === value ? "" : value)}
                    />
                  )}
                </For>
              </Tools>
            }
          />
        </div>
        <div data-cell="board">
          <BoardSizes label="Size" value={size()} offered={["small", "medium", "large"]} onChange={setSize} />
        </div>
        <div data-cell="groups">
          <IconInput label="Icon" />
        </div>
        <div data-cell="asked">
          <V2 label="Asked" options={views} value={asked()} onChange={(next) => (window.__k2GlideAsked = next)} />
        </div>
        {/* what an application draws itself from the tokens, with native radios */}
        <div data-cell="covered">
          <fieldset ref={segmentedGlide} class="own covered">
            <For each={["never", "ask", "automatic"]}>
              {(value, at) => (
                <label>
                  <input type="radio" name="covered" value={value} checked={at() === 0} />
                  {value}
                </label>
              )}
            </For>
          </fieldset>
        </div>
        <div data-cell="own">
          <fieldset ref={segmentedGlide} class="own">
            <For each={["user", "guest", "service account"]}>
              {(value, at) => (
                <label>
                  <input type="radio" name="own" value={value} checked={at() === 0} />
                  {value}
                </label>
              )}
            </For>
          </fieldset>
        </div>
      </div>
      <div class="k2b-ui">
        <div data-cell="v1">
          <V1 ariaLabel="Old" size="sm" options={views} value={old} onValueChange={setOld} />
        </div>
        <div data-cell="tiles">
          <Dropdown.Root
            label="Arrange"
            items={[
              {
                sectionLabel: "Layout",
                layout: "tiles",
                items: ["one", "two", "three"].map((value) => ({
                  label: value,
                  choice: "radio" as const,
                  closeOnSelect: false,
                  get checked() {
                    return tile() === value;
                  },
                  action: () => setTile(value),
                })),
              },
            ]}
          >
            <Dropdown.Trigger>Arrange</Dropdown.Trigger>
          </Dropdown.Root>
        </div>
        <div data-cell="menu">
          <Dropdown.Root
            label="Order"
            items={[
              {
                sectionLabel: "Sort",
                layout: "row",
                items: ["new", "old"].map((value) => ({
                  label: value,
                  choice: "radio" as const,
                  closeOnSelect: false,
                  get checked() {
                    return order() === value;
                  },
                  action: () => setOrder(value),
                })),
              },
            ]}
          >
            <Dropdown.Trigger>Order</Dropdown.Trigger>
          </Dropdown.Root>
        </div>
      </div>
    </>
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("segmented glide: #root is missing");
render(() => <Glides />, root);
window.__k2Mounted = true;
