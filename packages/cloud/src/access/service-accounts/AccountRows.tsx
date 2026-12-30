import { Chip, Icon, Row, VirtualList, type VirtualListProps } from "@k2b/ui/v2";
import { Show } from "solid-js";
import type { HomeAccount } from "./account-home";
import { accountImage, accountMark } from "./account-words";
import type { TimeContext } from "./key-time";

/** Service accounts one under the other: the robot, the name, what `line` says, and a mark for what somebody has to know. */
export function AccountRows<A extends HomeAccount>(props: {
  label: string;
  accounts: readonly A[];
  line: (account: A) => string;
  time: TimeContext;
  paging?: VirtualListProps<A>["paging"];
  onOpen: (account: A) => void;
}) {
  return (
    <VirtualList
      label={props.label}
      items={props.accounts}
      rowKey={(account) => account.id}
      lines={2}
      // The end of a key and its last use are what people look for here, so a narrow list wraps the line and cuts nothing.
      rowHeight="auto"
      loadingShape={{ lead: "avatar" }}
      paging={props.paging}
      row={(account) => (
        <Row
          avatar={{ name: account().name, image: accountImage(account()) }}
          lines={[account().name, props.line(account())]}
          end={
            <>
              <Show when={accountMark(account(), props.time)}>{(mark) => <Chip status={mark().status}>{mark().label}</Chip>}</Show>
              <Icon name="chevron-right" tone="subtle" />
            </>
          }
          onOpen={() => props.onOpen(account())}
        />
      )}
    />
  );
}
