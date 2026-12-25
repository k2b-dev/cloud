import { crypto } from "@k2b/stdlib";
import { Button, Check, Facts, Field, Inline, Input, Notice, Section, Tabs, Text, useLocale } from "@k2b/ui/v2";
import { createSignal, onMount, Show } from "solid-js";
import { forgetOnLeave } from "../../frame/forget-on-leave";
import { toolMessages } from "../../frame/messages";
import ToolScreen, { ToolPane } from "../../frame/ToolScreen";
import { useToolCopy } from "../../frame/tool-copy";
import type { Site } from "../../site";
import { decryptText, decryptWith, encryptFor, encryptText, fastKeyFits, type Problem, type Result } from "./cipher";
import { encryptionMessages } from "./messages";

type Tab = "symmetric" | "asymmetric";
type Deed = "encrypt" | "decrypt" | "keys";

export default function EncryptionTool(props: { site: Site }) {
  const locale = useLocale();
  const t = () => encryptionMessages.resolve([locale()]).t;
  const w = () => toolMessages.resolve([locale()]).t;
  const copy = useToolCopy();
  const [tab, setTab] = createSignal<Tab>("symmetric");
  const [symPayload, setSymPayload] = createSignal("");
  const [symKey, setSymKey] = createSignal("");
  const [symStretched, setSymStretched] = createSignal(true);
  const [asymPubKey, setAsymPubKey] = createSignal("");
  const [asymPrivKey, setAsymPrivKey] = createSignal("");
  const [asymPayload, setAsymPayload] = createSignal("");
  const [output, setOutput] = createSignal<{ text: string; deed: "encrypt" | "decrypt" }>();
  const [problem, setProblem] = createSignal<Problem>();
  // a failure that no field explains, such as a browser that could not make a key pair
  const [failed, setFailed] = createSignal<Deed>();
  const [running, setRunning] = createSignal<Deed>();
  const [available, setAvailable] = createSignal(true);
  onMount(() => setAvailable(!!globalThis.crypto?.subtle));

  // an answer counts only while the page still holds what it was asked about
  let turn = 0;
  const forget = () => {
    turn++;
    setOutput(undefined);
    setProblem(undefined);
    setFailed(undefined);
    setRunning(undefined);
  };
  /** Sets a field and takes away what was said about the old value. */
  const change = (set: (value: string) => string) => (value: string) => {
    set(value);
    setProblem(undefined);
    setFailed(undefined);
  };
  const run = async (deed: Deed, work: () => Promise<() => void>) => {
    forget();
    const own = turn;
    setRunning(deed);
    try {
      const show = await work();
      if (own === turn) show();
    } catch {
      if (own === turn) setFailed(deed);
    } finally {
      if (own === turn) setRunning(undefined);
    }
  };
  const answer = (deed: "encrypt" | "decrypt", work: () => Promise<Result>) =>
    run(deed, async () => {
      const result = await work();
      return () => (result.ok ? setOutput({ text: result.text, deed }) : setProblem(result));
    });
  const at = (field: Problem["field"]) => {
    const current = problem();
    return current?.field === field ? t()[current.reason] : undefined;
  };
  // said while typing, as long as the key cannot work without stretching
  const symKeyError = () => at("key") ?? (!symStretched() && symKey() && !fastKeyFits(symKey()) ? t().hexKey : undefined);
  const switchTo = (next: Tab) => {
    forget();
    setTab(next);
  };
  // no key and no text stays behind in a page the browser keeps for "Back"
  forgetOnLeave(() => {
    forget();
    for (const set of [setSymPayload, setSymKey, setAsymPubKey, setAsymPrivKey, setAsymPayload]) set("");
  });
  const blocked = () => !!running() || !available();
  const symReady = () => !!symPayload() && !!symKey() && !blocked();
  // the name says which key, never what it holds
  const copyKey = (label: () => string, key: () => string) => (
    <Button variant="ghost" icon="copy" label={label()} disabled={!key()} onClick={() => void copy(key())} />
  );
  return (
    <ToolScreen site={props.site}>
      <ToolPane
        lead="input"
        scrollKey="tools-encryption"
        label={w().result}
        head={
          <Tabs
            label={w().kind}
            items={[
              { label: t().tabSymmetric, icon: "key", current: tab() === "symmetric", onClick: () => switchTo("symmetric") },
              { label: t().tabAsymmetric, icon: "lock-share", current: tab() === "asymmetric", onClick: () => switchTo("asymmetric") },
            ]}
          />
        }
        input={
          <>
            <Show when={!available()}>
              <Notice tone="bad">{t().unavailable}</Notice>
            </Show>
            <Show when={tab() === "symmetric"}>
              <Section icon="cursor-text" title={w().input} measure>
                <Field>
                  <Text type="body">{t().symIntro}</Text>
                </Field>
                <Field label={t().payloadLabel} hint={t().symPayloadDescription} error={at("payload")}>
                  <Input
                    multiline
                    autocomplete="off"
                    spellcheck={false}
                    placeholder={t().symPayloadPlaceholder}
                    value={symPayload()}
                    onInput={change(setSymPayload)}
                  />
                </Field>
                <Field label={t().keyLabel} hint={t().keyDescription} error={symKeyError()}>
                  {/* `one-time-code`: a password manager neither offers to save this key nor puts a saved one here */}
                  <Input
                    type="password"
                    icon="key"
                    autocomplete="one-time-code"
                    spellcheck={false}
                    autocapitalize="off"
                    placeholder={t().keyPlaceholder}
                    value={symKey()}
                    onInput={change(setSymKey)}
                  />
                </Field>
                <Field hint={`${t().symStretchedHint} ${t().symFastHint}`}>
                  <Check
                    switch
                    label={t().stretchedLabel}
                    checked={symStretched()}
                    onChange={(value) => {
                      setSymStretched(value);
                      setProblem(undefined);
                    }}
                  />
                </Field>
                <Field>
                  <Inline wrap>
                    <Button
                      icon="lock-open"
                      busy={running() === "decrypt"}
                      disabled={!symReady()}
                      onClick={() => void answer("decrypt", () => decryptText(symPayload(), symKey()))}
                    >
                      {t().decrypt}
                    </Button>
                    <Button
                      variant="primary"
                      icon="lock"
                      busy={running() === "encrypt"}
                      disabled={!symReady()}
                      onClick={() => void answer("encrypt", () => encryptText(symPayload(), symKey(), symStretched()))}
                    >
                      {t().encrypt}
                    </Button>
                  </Inline>
                </Field>
              </Section>
            </Show>
            <Show when={tab() === "asymmetric"}>
              <Section icon="lock-share" title={t().keyPair} measure>
                <Field
                  hint={`${t().exampleLabel} ${t().exampleAlice} ${t().exampleKeyPair} ${t().exampleEncrypt} ${t().exampleDecrypt} ${t().exampleNobody}`}
                >
                  <Text type="body">{t().asymIntro}</Text>
                </Field>
                <Field>
                  <Inline>
                    <Button
                      icon="key"
                      busy={running() === "keys"}
                      disabled={blocked()}
                      onClick={() =>
                        void run("keys", async () => {
                          const keys = await crypto.asymmetric.generate();
                          return () => {
                            setAsymPubKey(keys.publicKey);
                            setAsymPrivKey(keys.privateKey);
                          };
                        })
                      }
                    >
                      {t().generateKeys}
                    </Button>
                  </Inline>
                </Field>
                <Field label={t().publicKeyLabel} hint={t().publicKeyDescription} error={at("publicKey")}>
                  <Input
                    multiline
                    autocomplete="off"
                    spellcheck={false}
                    autocapitalize="off"
                    placeholder={t().publicKeyPlaceholder}
                    value={asymPubKey()}
                    end={copyKey(() => t().copyPublicKey, asymPubKey)}
                    onInput={change(setAsymPubKey)}
                  />
                </Field>
                <Field label={t().privateKeyLabel} hint={t().privateKeyDescription} error={at("privateKey")}>
                  <Input
                    multiline
                    autocomplete="off"
                    spellcheck={false}
                    autocapitalize="off"
                    placeholder={t().privateKeyPlaceholder}
                    value={asymPrivKey()}
                    end={copyKey(() => t().copyPrivateKey, asymPrivKey)}
                    onInput={change(setAsymPrivKey)}
                  />
                </Field>
              </Section>
              <Section icon="lock" title={t().encryptDecrypt} measure>
                <Field label={t().payloadLabel} hint={t().asymHint} error={at("payload")}>
                  <Input
                    multiline
                    autocomplete="off"
                    spellcheck={false}
                    placeholder={t().asymPayloadPlaceholder}
                    value={asymPayload()}
                    onInput={change(setAsymPayload)}
                  />
                </Field>
                <Field>
                  <Inline wrap>
                    <Button
                      icon="lock-open"
                      busy={running() === "decrypt"}
                      disabled={!asymPayload() || !asymPrivKey() || blocked()}
                      onClick={() => void answer("decrypt", () => decryptWith(asymPayload(), asymPrivKey()))}
                    >
                      {t().decrypt}
                    </Button>
                    <Button
                      variant="primary"
                      icon="lock"
                      busy={running() === "encrypt"}
                      disabled={!asymPayload() || !asymPubKey() || blocked()}
                      onClick={() => void answer("encrypt", () => encryptFor(asymPayload(), asymPubKey()))}
                    >
                      {t().encrypt}
                    </Button>
                  </Inline>
                </Field>
              </Section>
            </Show>
          </>
        }
        result={
          <>
            <Show when={failed()}>{(deed) => <Notice tone="bad">{deed() === "keys" ? t().errKeyGenFailed : t().errFailed}</Notice>}</Show>
            <Section icon="file-code" title={t().output} summary={output() ? undefined : t().pressForResult} measure>
              <Show when={output()}>
                {(made) => (
                  <Facts
                    items={[
                      {
                        label: made().deed === "encrypt" ? t().encryptedText : t().decryptedText,
                        value: made().text,
                        mono: true,
                        copy: made().text,
                      },
                    ]}
                  />
                )}
              </Show>
            </Section>
          </>
        }
      />
    </ToolScreen>
  );
}
