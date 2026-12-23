import Invoices, { states } from "../skills/k2b-ui/recipes/period-picker";
import { LocaleProvider } from "../src/intl/locale";

export function PeriodRecipe(props: { scene: string }) {
  const state = Object.entries(states).find(([name]) => name === props.scene)?.[1];
  const View = !state ? Invoices : typeof state === "function" ? state : state.render;
  return (
    <LocaleProvider locale="en-GB">
      <View />
    </LocaleProvider>
  );
}
