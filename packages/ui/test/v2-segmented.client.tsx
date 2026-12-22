import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Field, Pane, Section, SegmentedControl, Workspace } from "../src/v2";

// The settings of an image converter (SegmentedControl): the format as one of three values under its section, and the
// unit of a size in a field, inside a form; what was chosen lands on window for the test.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Format?: string;
    __compactSegments: (compact: boolean) => void;
    __disableSegments: (disabled: boolean) => void;
  }
}

const [format, setFormat] = createSignal("webp");
window.__k2Format = format();
const [compact, setCompact] = createSignal(false);
window.__compactSegments = setCompact;
const [disabled, setDisabled] = createSignal(false);
window.__disableSegments = setDisabled;

const root = document.getElementById("root");
if (!root) throw new Error("segmented: #root is missing");
render(
  () => (
    // the page's form around the workspace (the test page shows it as contents), so the form sends both values
    <form id="settings">
      <Workspace>
        <Pane label="Einstellungen">
          <Section title="Format">
            <SegmentedControl
              label="Format"
              compact={compact()}
              name="format"
              options={[
                { value: "jpeg", label: "JPEG" },
                { value: "png", label: "PNG" },
                { value: "webp", label: "WebP" },
              ]}
              value={format()}
              onChange={(next) => {
                setFormat(next);
                window.__k2Format = next;
              }}
            />
          </Section>
          <Section title="Größe">
            <Field label="Einheit" name="unit" hint="Wie die Größe gemessen wird.">
              <SegmentedControl
                options={[
                  { value: "px", label: "Pixel", icon: "dimensions" },
                  { value: "percent", label: "Prozent", icon: "percentage", iconOnly: compact() },
                ]}
                value="px"
              />
            </Field>
          </Section>
          <Section title="Konto">
            {/* the kind of account above a sign-in form: each value its own address, the whole width */}
            <SegmentedControl
              label="Kontoart"
              compact={compact()}
              disabled={disabled()}
              wide
              value="cloud"
              options={[
                { value: "cloud", label: "Cloud-Konto", iconOnly: compact(), href: "?method=cloud" },
                { value: "freeipa", label: "FreeIPA", icon: compact() ? "key" : undefined, iconOnly: compact(), href: "?method=freeipa" },
              ]}
            />
          </Section>
        </Pane>
      </Workspace>
    </form>
  ),
  root,
);
window.__k2Mounted = true;
