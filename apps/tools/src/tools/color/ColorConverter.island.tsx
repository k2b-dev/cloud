import { Button, Canvas, ColorInput, Facts, Field, Input, Section, useLocale } from "@k2b/ui/v2";
import { batch, createSignal } from "solid-js";
import { toolMessages } from "../../frame/messages";
import ToolScreen, { ToolPane } from "../../frame/ToolScreen";
import { useToolCopy } from "../../frame/tool-copy";
import type { Site } from "../../site";
import { contrast, hexToRgb, hslToRgb, luminance, parseHsl, parseRgb, rgbToHex, rgbToHsl, shownRatio } from "./convert";
import { colorMessages } from "./messages";

type Source = "hex" | "rgb" | "hsl" | "picker";

export default function ColorConverter(props: { site: Site }) {
  const locale = useLocale();
  const t = () => colorMessages.resolve([locale()]).t;
  const [hex, setHex] = createSignal("#3b82f6");
  const [rgb, setRgb] = createSignal("59, 130, 246");
  const [hsl, setHsl] = createSignal("217, 91%, 60%");
  const [pickerColor, setPickerColor] = createSignal("#3b82f6");
  const [hexError, setHexError] = createSignal<string | undefined>();
  const [rgbError, setRgbError] = createSignal<string | undefined>();
  const [hslError, setHslError] = createSignal<string | undefined>();

  let isUpdating = false;

  const syncFrom = (source: Source) => {
    if (isUpdating) return;
    isUpdating = true;
    batch(() => {
      // Clear errors for the source field
      if (source === "hex") setHexError(undefined);
      if (source === "rgb") setRgbError(undefined);
      if (source === "hsl") setHslError(undefined);

      if (source === "picker") {
        const val = pickerColor();
        setHex(val);
        setHexError(undefined);
        const c = hexToRgb(val);
        if (c) {
          setRgb(`${c[0]}, ${c[1]}, ${c[2]}`);
          setRgbError(undefined);
          const [h, s, l] = rgbToHsl(...c);
          setHsl(`${h}, ${s}%, ${l}%`);
          setHslError(undefined);
        }
      } else if (source === "hex") {
        const val = hex().startsWith("#") ? hex() : `#${hex()}`;
        const c = hexToRgb(val);
        if (c) {
          setHex(val);
          setPickerColor(val);
          setRgb(`${c[0]}, ${c[1]}, ${c[2]}`);
          setRgbError(undefined);
          const [h, s, l] = rgbToHsl(...c);
          setHsl(`${h}, ${s}%, ${l}%`);
          setHslError(undefined);
        } else if (hex().replace("#", "").length >= 6) {
          setHexError(t().invalidHex);
        }
      } else if (source === "rgb") {
        const c = parseRgb(rgb());
        if (c) {
          const h = rgbToHex(...c);
          setHex(h);
          setPickerColor(h);
          setHexError(undefined);
          const [hh, s, l] = rgbToHsl(...c);
          setHsl(`${hh}, ${s}%, ${l}%`);
          setHslError(undefined);
        } else if (rgb().trim().length > 0) {
          setRgbError(t().invalidRgb);
        }
      } else if (source === "hsl") {
        const c = parseHsl(hsl());
        if (c) {
          const [r, g, b] = hslToRgb(...c);
          const h = rgbToHex(r, g, b);
          setHex(h);
          setPickerColor(h);
          setHexError(undefined);
          setRgb(`${r}, ${g}, ${b}`);
          setRgbError(undefined);
        } else if (hsl().trim().length > 0) {
          setHslError(t().invalidHsl);
        }
      }
    });
    isUpdating = false;
  };

  const copy = useToolCopy();
  const w = () => toolMessages.resolve([locale()]).t;
  const number = (value: number) => new Intl.NumberFormat(locale(), { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(value);
  // against white (luminance 1) or black (0); an unreadable colour says nothing
  const ratioText = (ground: number) => {
    const rgb = hexToRgb(pickerColor());
    if (!rgb) return "–";
    const result = contrast(luminance(rgb), ground);
    return t().ratio({ ratio: number(shownRatio(result.ratio)), grade: result.grade });
  };
  // What is copied is written from the color the field was read as, never from its text, so it is always one CSS color.
  // A field that holds no color has nothing to copy.
  const copyButton = (value: () => string | undefined) => (
    <Button variant="ghost" icon="copy" label={w().copy} disabled={!value()} onClick={() => void copy(value()!)} />
  );
  const hexCopy = () => {
    const c = hexToRgb(hex());
    return c ? rgbToHex(...c) : undefined;
  };
  const rgbCopy = () => {
    const c = parseRgb(rgb());
    return c ? `rgb(${c.join(", ")})` : undefined;
  };
  const hslCopy = () => {
    const c = parseHsl(hsl());
    return c ? `hsl(${c[0]}, ${c[1]}%, ${c[2]}%)` : undefined;
  };
  return (
    <ToolScreen site={props.site}>
      <ToolPane
        lead="result"
        scrollKey="tools-color"
        label={w().result}
        result={
          <Section icon="palette" title={t().colorPicker} summary={t().hint} measure>
            {/* the colour itself, large: the page's hero; it is picked with the colour field beside it */}
            <Canvas label={t().colorPicker} height={240}>
              <span
                style={{
                  display: "block",
                  // the border counts into the height, so the drawing does not cut it off
                  "box-sizing": "border-box",
                  height: "100%",
                  // on the text edge of the page, which is narrower on the phone
                  margin: "0 var(--k2-edge)",
                  "border-radius": "var(--k2-r-control)",
                  // of the text colour, so a white area has an edge on a light page and a black one on a dark page
                  border: "1px solid color-mix(in srgb, currentColor 12%, transparent)",
                  "background-color": pickerColor(),
                }}
              />
            </Canvas>
            {/* what the colour is good for: its contrast to white and black text grounds, as WCAG counts it */}
            <Facts
              items={[
                { label: t().onWhite, value: ratioText(1) },
                { label: t().onBlack, value: ratioText(0) },
              ]}
            />
          </Section>
        }
        input={
          // k2b-ui gap: a v2 Input for technical values in monospace (HEX, RGB, HSL); the fields stay proportional
          <Section icon="adjustments-horizontal" title={w().input} measure>
            <Field label={t().colorPicker}>
              <ColorInput
                value={pickerColor()}
                onChange={(value) => {
                  setPickerColor(value);
                  syncFrom("picker");
                }}
              />
            </Field>
            <Field label="HEX" hint={t().hexDescription} error={hexError()}>
              <Input
                placeholder="#000000"
                value={hex()}
                end={copyButton(hexCopy)}
                onInput={(value) => {
                  setHex(value);
                  syncFrom("hex");
                }}
              />
            </Field>
            <Field label="RGB" hint={t().rgbDescription} error={rgbError()}>
              <Input
                placeholder="255, 255, 255"
                value={rgb()}
                end={copyButton(rgbCopy)}
                onInput={(value) => {
                  setRgb(value);
                  syncFrom("rgb");
                }}
              />
            </Field>
            <Field label="HSL" hint={t().hslDescription} error={hslError()}>
              <Input
                placeholder="360, 100%, 100%"
                value={hsl()}
                end={copyButton(hslCopy)}
                onInput={(value) => {
                  setHsl(value);
                  syncFrom("hsl");
                }}
              />
            </Field>
          </Section>
        }
      />
    </ToolScreen>
  );
}
