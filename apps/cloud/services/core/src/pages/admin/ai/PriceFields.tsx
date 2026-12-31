import type { AiModelPricing } from "@k2b/cloud/shared";
import { Field, Input, Text, useLocale } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { aiAreaMessages } from "./messages";

export function tokenDraft(price?: AiModelPricing | null) {
  const tokens = price && "inputPerMillion" in price ? price : null;
  return {
    inputPerMillion: tokens?.inputPerMillion ?? null,
    outputPerMillion: tokens?.outputPerMillion ?? null,
    cacheReadPerMillion: tokens?.cacheReadPerMillion ?? null,
    cacheWritePerMillion: tokens?.cacheWritePerMillion ?? null,
  };
}

type Prices = ReturnType<typeof tokenDraft>;

export function tokenPricing({ inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion }: Prices) {
  if (inputPerMillion === null || outputPerMillion === null) return null;
  return {
    inputPerMillion,
    outputPerMillion,
    ...(cacheReadPerMillion !== null ? { cacheReadPerMillion } : {}),
    ...(cacheWritePerMillion !== null ? { cacheWritePerMillion } : {}),
  };
}

export function PriceFields(props: {
  value: Prices;
  /** What the server would refuse, at its price. */
  refused?: Partial<Record<keyof Prices, string>>;
  unit: string | null;
  example?: string;
  disabled: boolean;
  onChange: (values: Partial<Prices>) => void;
}) {
  const locale = useLocale();
  const t = () => aiAreaMessages.resolve([locale()]).t;
  function rate(key: keyof Prices) {
    return (
      <Input
        type="number"
        min={0}
        value={String(props.value[key] ?? "")}
        disabled={props.disabled}
        end={<Show when={props.unit}>{(unit) => <Text type="meta">{t().perMillion({ unit: unit() })}</Text>}</Show>}
        onInput={(raw) => props.onChange({ [key]: raw.trim() === "" ? null : Number(raw) })}
      />
    );
  }
  // each price has a hint at least as long as its error, which then takes the hint's room and moves nothing
  return (
    <>
      <Field.Row>
        <Field label={t().inPrice} hint={[t().priceHint, props.example].filter(Boolean).join(" ")} error={props.refused?.inputPerMillion}>
          {rate("inputPerMillion")}
        </Field>
        <Field label={t().outPrice} hint={t().priceHint} error={props.refused?.outputPerMillion}>
          {rate("outputPerMillion")}
        </Field>
      </Field.Row>
      <Field.Row>
        <Field label={t().cachedInput} optional={t().optional} hint={t().cacheFallback} error={props.refused?.cacheReadPerMillion}>
          {rate("cacheReadPerMillion")}
        </Field>
        <Field label={t().cacheWrite} optional={t().optional} hint={t().priceHint} error={props.refused?.cacheWritePerMillion}>
          {rate("cacheWritePerMillion")}
        </Field>
      </Field.Row>
    </>
  );
}
