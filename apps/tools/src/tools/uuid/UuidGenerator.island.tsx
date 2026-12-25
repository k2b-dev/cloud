import { crypto } from "@k2b/stdlib";
import { Button, Facts, Field, Notice, Section, Slider, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, onMount, Show } from "solid-js";
import { toolMessages } from "../../frame/messages";
import ToolScreen, { ToolPane } from "../../frame/ToolScreen";
import { useToolCopy } from "../../frame/tool-copy";
import type { Site } from "../../site";
import { uuidMessages } from "./messages";

export default function UuidGenerator(props: { site: Site }) {
  const locale = useLocale();
  const t = () => uuidMessages.resolve([locale()]).t;
  const w = () => toolMessages.resolve([locale()]).t;
  const copy = useToolCopy();
  const [count, setCount] = createSignal(1);
  const [nonce, setNonce] = createSignal(0);
  // Server and first browser picture show the same empty list; the UUIDs come with the browser (they are random).
  const [available, setAvailable] = createSignal<boolean>();
  onMount(() => setAvailable(typeof globalThis.crypto?.randomUUID === "function"));
  const uuids = createMemo(() => {
    nonce();
    if (!available()) return [];
    return Array.from({ length: count() }, () => crypto.common.uuid());
  });
  const copyAll = () => ({ label: t().copyAll, icon: "copy", disabled: !uuids().length, onClick: () => void copy(uuids().join("\n")) });
  return (
    <ToolScreen
      site={props.site}
      primary={copyAll()}
      end={
        <>
          <Button icon="refresh" disabled={!available()} onClick={() => setNonce((value) => value + 1)}>
            {t().regenerate}
          </Button>
          <Button variant="primary" icon="copy" floats disabled={!uuids().length} onClick={copyAll().onClick}>
            {t().copyAll}
          </Button>
        </>
      }
    >
      <ToolPane
        lead="input"
        scrollKey="tools-uuid"
        label={w().result}
        input={
          <>
            <Show when={available() === false}>
              <Notice tone="bad">{t().unavailable}</Notice>
            </Show>
            <Section icon="adjustments-horizontal" title={w().settings} measure>
              <Field label={t().count} hint={t().countDescription} optional="1–100">
                <Slider min={1} max={100} value={count()} onChange={setCount} />
              </Field>
            </Section>
          </>
        }
        result={
          // technical values in monospace, each with its copy; the count is a quiet number at the head
          <Section icon="fingerprint" title={w().result} count={uuids().length || undefined} measure>
            <Facts items={uuids().map((uuid, index) => ({ label: String(index + 1), value: uuid, mono: true, copy: uuid }))} />
          </Section>
        }
      />
    </ToolScreen>
  );
}
