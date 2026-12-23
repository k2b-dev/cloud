import FilteredOrders, { states } from "../skills/k2b-ui/recipes/filtered-table";
import { LocaleProvider } from "../src/intl/locale";

export function Orders(props: { scene: string }) {
  const state = Object.entries(states).find(([name]) => name === props.scene)?.[1];
  const View = !state ? FilteredOrders : typeof state === "function" ? state : state.render;
  return (
    <LocaleProvider locale="en-GB">
      <View />
    </LocaleProvider>
  );
}
