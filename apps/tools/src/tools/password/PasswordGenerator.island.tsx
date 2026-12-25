import { password as pwdGen } from "@k2b/stdlib";
import { Button, Canvas, Check, Chip, Choice, Facts, Field, Inline, Progress, Section, Slider, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import { forgetOnLeave } from "../../frame/forget-on-leave";
import { toolMessages } from "../../frame/messages";
import ToolScreen, { ToolPane } from "../../frame/ToolScreen";
import { useToolCopy } from "../../frame/tool-copy";
import type { Site } from "../../site";
import { passwordMessages } from "./messages";

type PasswordMode = "random" | "memorable" | "pin";

const tone = (mode: PasswordMode, char: string): string | undefined => {
  if (mode === "pin" || /\d/.test(char)) return "var(--k2-blue)";
  if (mode === "memorable" && char === "-") return "var(--k2-bad)";
  if (/[^A-Za-z0-9]/.test(char)) return "var(--k2-warn-ink)";
  return undefined;
};

/**
 * Passwords on v2: the kind as a choice with what it is good for, its settings as fields and switches, and the result
 * drawn large with digits and symbols in their own colour. Copy is the page's main deed; "Neu" draws another one.
 */
export default function PasswordGenerator(props: { site: Site }) {
  const locale = useLocale();
  const t = () => passwordMessages.resolve([locale()]).t;
  const w = () => toolMessages.resolve([locale()]).t;
  const copy = useToolCopy();
  const [mode, setMode] = createSignal<PasswordMode>("random");
  const hint = () => (mode() === "memorable" ? t().memorableBody : mode() === "pin" ? t().pinBody : t().randomBody);
  const [randomLength, setRandomLength] = createSignal(20);
  const [randomUppercase, setRandomUppercase] = createSignal(true);
  const [randomNumbers, setRandomNumbers] = createSignal(true);
  const [randomSymbols, setRandomSymbols] = createSignal(false);
  const [memorableWords, setMemorableWords] = createSignal(4);
  const [memorableCapitalize, setMemorableCapitalize] = createSignal(false);
  const [memorableFullWords, setMemorableFullWords] = createSignal(true);
  const [memorableNumber, setMemorableNumber] = createSignal(false);
  const [memorableSymbol, setMemorableSymbol] = createSignal(false);
  const [pinLength, setPinLength] = createSignal(6);
  const [nonce, setNonce] = createSignal(0);
  // made in the browser only: a password made while the server renders would differ from the one the island makes, and
  // a secret has no business in the page's markup. Until then the drawing keeps its place empty.
  const [mounted, setMounted] = createSignal(false);
  onMount(() => setMounted(true));
  const password = createMemo(() => {
    nonce();
    if (!mounted()) return "";
    switch (mode()) {
      case "memorable":
        return pwdGen.memorable({
          words: memorableWords(),
          capitalize: memorableCapitalize(),
          fullWords: memorableFullWords(),
          addNumber: memorableNumber(),
          addSymbol: memorableSymbol(),
        });
      case "pin":
        return pwdGen.pin({ length: pinLength() });
      default:
        return pwdGen.random({ length: randomLength(), uppercase: randomUppercase(), numbers: randomNumbers(), symbols: randomSymbols() });
    }
  });
  const strength = createMemo(() => pwdGen.strength(password()));
  // What the password holds, from its settings, not from the password itself: the server renders the same chips the
  // island shows after it made the password, so nothing moves on mount. (stdlib puts each chosen kind in.)
  const contents = createMemo(() => {
    const kinds = (list: (string | false)[]) => list.filter((kind): kind is string => kind !== false);
    switch (mode()) {
      case "memorable":
        return kinds([
          memorableCapitalize() && t().uppercase,
          t().lowercase,
          memorableNumber() && t().digits,
          memorableSymbol() && t().symbols,
        ]);
      case "pin":
        return [];
      default:
        return kinds([randomUppercase() && t().uppercase, t().lowercase, randomNumbers() && t().digits, randomSymbols() && t().symbols]);
    }
  });
  // The passwords left behind, in this tab's memory only (never stored, gone on reload). One enters when it is left
  // with "Neu" or copied, never on a step of a setting: six presses on the length are no six passwords anyone chose.
  const [recent, setRecent] = createSignal<{ value: string; time: string }[]>([]);
  const remember = (value: string) => {
    if (!value || recent()[0]?.value === value) return;
    const time = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date());
    setRecent((list) => [{ value, time }, ...list.filter((entry) => entry.value !== value)].slice(0, 5));
  };
  const refresh = () => {
    remember(password());
    setNonce((value) => value + 1);
  };
  const copyPassword = () => {
    remember(password());
    void copy(password());
  };
  // no password stays behind in a page the browser keeps for "Back"; coming back shows a new one
  forgetOnLeave(() => {
    setRecent([]);
    setNonce((value) => value + 1);
  });
  const copyAction = () => ({ label: t().copyPassword, icon: "copy", onClick: copyPassword });
  return (
    <ToolScreen
      site={props.site}
      primary={copyAction()}
      end={
        <Button variant="primary" icon="copy" floats onClick={copyPassword}>
          {t().copyPassword}
        </Button>
      }
    >
      <ToolPane
        lead="result"
        scrollKey="tools-password"
        label={t().generatedPassword}
        result={
          <>
            <Section
              icon="key"
              title={t().generatedPassword}
              measure
              actions={[{ label: t().refreshPassword, icon: "refresh", onClick: refresh }]}
            >
              {/* The password is drawn: large, sign by sign, digits and symbols in their own colour, wrapped anywhere. */}
              <Canvas label={t().generatedPassword} height={120}>
                <div
                  style={{
                    display: "grid",
                    "place-items": "center",
                    height: "100%",
                    padding: "0 20px",
                    "container-type": "inline-size",
                    "overflow-y": "auto",
                    "text-align": "center",
                    "overflow-wrap": "anywhere",
                    // the lines share the signs evenly, so no single sign stands alone on the last line
                    "text-wrap": "balance",
                    "user-select": "all",
                  }}
                >
                  {/* three steps by length keep the 120 px drawing whole, the short ones as the figure of the page (30). No
                        step is wider than the drawing (100cqw) allows for one line of signs at 0.8 em each: room for a
                        fallback face whose M and W are wider than a mono sign (seen on the test VM), so 20 signs stay on
                        one line on a phone instead of leaving signs alone; anything longer scrolls inside */}
                  <span
                    style={{
                      "font-family": "var(--k2-font-mono)",
                      "font-weight": 600,
                      "line-height": 1.3,
                      "font-size": `min(${password().length <= 20 ? 30 : password().length <= 40 ? 22 : 16}px, max(16px, calc(100cqw / ${Math.max(1, Math.min(password().length, 20)) * 0.8})))`,
                    }}
                  >
                    <For each={password().split("")}>{(char) => <span style={{ color: tone(mode(), char) }}>{char}</span>}</For>
                  </span>
                </div>
              </Canvas>
              {/* the strength is a value with a limit: a bar and its word; 128 bits and more fill it */}
              <Inline>
                <Progress
                  value={Math.min(128, Math.round(strength().entropy))}
                  of={128}
                  status={password() && strength().score < 2 ? "bad" : undefined}
                  label={
                    password()
                      ? `${t().strength}: ${t().strengthLabel({ word: t().strengthWord({ score: strength().score }), bits: Math.round(strength().entropy) })}`
                      : t().strength
                  }
                />
              </Inline>
              <Show when={contents().length > 0}>
                <Inline>
                  <For each={contents()}>{(kind) => <Chip>{kind}</Chip>}</For>
                </Inline>
              </Show>
            </Section>
            <Show when={recent().length > 0}>
              <Section icon="history" title={t().recent} count={recent().length} summary={t().recentHint} measure>
                <Facts items={recent().map((entry) => ({ label: entry.time, value: entry.value, mono: true, copy: entry.value }))} />
              </Section>
            </Show>
          </>
        }
        input={
          <Section icon="adjustments-horizontal" title={w().settings} measure>
            <Field label={t().passwordType} hint={hint()}>
              <Choice
                name="password-mode"
                value={mode()}
                onChange={(value) => setMode(value as PasswordMode)}
                options={[
                  { value: "random", label: t().modeRandom },
                  { value: "memorable", label: t().modeMemorable },
                  { value: "pin", label: t().modePin },
                ]}
              />
            </Field>
            <Show when={mode() === "random"}>
              <Field label={t().characters} optional="8–64">
                <Slider min={8} max={64} value={randomLength()} onChange={setRandomLength} />
              </Field>
              <Check switch label={t().uppercase} checked={randomUppercase()} onChange={setRandomUppercase} />
              <Check switch label={t().numbers} checked={randomNumbers()} onChange={setRandomNumbers} />
              <Check switch label={t().symbols} checked={randomSymbols()} onChange={setRandomSymbols} />
            </Show>
            <Show when={mode() === "memorable"}>
              <Field label={t().words} optional="3–8">
                <Slider min={3} max={8} value={memorableWords()} onChange={setMemorableWords} />
              </Field>
              <Check switch label={t().capitalizeFirstLetter} checked={memorableCapitalize()} onChange={setMemorableCapitalize} />
              <Check switch label={t().useFullWords} checked={memorableFullWords()} onChange={setMemorableFullWords} />
              <Check switch label={t().addNumber} checked={memorableNumber()} onChange={setMemorableNumber} />
              <Check switch label={t().addSymbol} checked={memorableSymbol()} onChange={setMemorableSymbol} />
            </Show>
            <Show when={mode() === "pin"}>
              <Field label={t().digits} optional="4–12">
                <Slider min={4} max={12} value={pinLength()} onChange={setPinLength} />
              </Field>
            </Show>
          </Section>
        }
      />
    </ToolScreen>
  );
}
