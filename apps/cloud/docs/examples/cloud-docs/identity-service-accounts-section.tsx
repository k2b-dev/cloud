import { ServiceAccounts } from "@k2b/cloud/access/v2";
import { Show } from "solid-js";

export function ItemAccounts(props: { item: { id: string; level: "read" | "write" | "admin" } }) {
  return (
    <Show when={props.item.level === "admin"}>
      <ServiceAccounts type="inventory.item" id={props.item.id} />
    </Show>
  );
}
