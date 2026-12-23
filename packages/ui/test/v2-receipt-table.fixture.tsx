import ReceiptTable, { states } from "../skills/k2b-ui/recipes/receipt-table";
import { LocaleProvider } from "../src/intl/locale";

export function Receipts(props: { scene: string }) {
  const View = Object.entries(states).find(([name]) => name === props.scene)?.[1] ?? ReceiptTable;
  return (
    <LocaleProvider locale="en-GB">
      <View />
    </LocaleProvider>
  );
}
