import { formatFileViewSize } from "@k2b/ui";
import { VirtualTableBody } from "@k2b/ui/v2";
import type { MessageInspector } from "../../contracts";

export function PlacementRows(props: { message: MessageInspector; notApplicable: string; none: string }) {
  return (
    <VirtualTableBody
      items={props.message.placements}
      columns={5}
      rowKey={(placement) =>
        "remoteId" in placement
          ? `${props.message.id}:${placement.folderId}:jmap:${placement.remoteId}`
          : `${props.message.id}:${placement.folderId}:imap:${placement.uidValidity}:${placement.uid}`
      }
      estimate={() => 20}
      row={(item) => {
        const address = () => {
          const placement = item();
          return "remoteId" in placement
            ? { id: placement.remoteId, validity: props.notApplicable }
            : { id: placement.uid, validity: placement.uidValidity };
        };
        return (
          <tr>
            <td title={item().remotePath}>{item().folderName}</td>
            <td>
              <code>{address().id}</code>
            </td>
            <td>
              <code>{address().validity}</code>
            </td>
            <td>{item().flags.join(", ") || props.none}</td>
            <td>{item().keywords.join(", ") || props.none}</td>
          </tr>
        );
      }}
    />
  );
}

export function MimePartRows(props: { message: MessageInspector; inline: string }) {
  return (
    <VirtualTableBody
      items={props.message.parts}
      columns={5}
      rowKey={(part) => `${props.message.id}:${part.partPath}`}
      estimate={() => 20}
      row={(part) => (
        <tr>
          <td>
            <code>{part().partPath}</code>
          </td>
          <td>{part().contentType}</td>
          <td>{part().disposition ?? props.inline}</td>
          <td>{formatFileViewSize(part().sizeBytes)}</td>
          <td>{part().hydrationStatus}</td>
        </tr>
      )}
    />
  );
}

export function HeaderRows(props: { message: MessageInspector }) {
  return (
    <VirtualTableBody
      // A message's original header block is immutable. Even identical fields have a distinct line in it.
      items={props.message.headers.map((header, line) => ({ header, key: `${props.message.id}:${line}` }))}
      rowKey={(item) => item.key}
      columns={2}
      headRows={0}
      estimate={() => 24}
      row={(item) => (
        <tr>
          <th scope="row">{item().header.name}</th>
          <td>
            <code>{item().header.value}</code>
          </td>
        </tr>
      )}
    />
  );
}
