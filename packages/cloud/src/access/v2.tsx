import { openDialog } from "@k2b/ui/v2";
import { onCleanup } from "solid-js";
import type { AccessDialogProps } from "./AccessDialog";
import { AccessDialogV2 } from "./AccessDialogV2";

export type { AccessDialogProps, FoundServiceAccount, PendingAccessEntry } from "./AccessDialog";
export { AccessEditor, createAccessEditor } from "./AccessDialogV2";
export { AccessListV2 as AccessList } from "./AccessListV2";
export { AccessSummaryV2 as AccessSummary } from "./AccessSummaryV2";
export type { AccessSummaryProps } from "./access-summary";
export { accessMessages } from "./messages";
export type { PermissionEditorProps } from "./PermissionEditor";
export { PermissionEditorV2 as PermissionEditor } from "./PermissionEditorV2";
export {
  type PickedPrincipal,
  PrincipalPickerV2 as PrincipalPicker,
  type PrincipalPickerV2Props as PrincipalPickerProps,
} from "./PrincipalPickerV2";
export { principalFace } from "./principal-face";
export type { ResourceApiKey, ResourceApiKeyPermissionOption } from "./ResourceApiKeys";
export { ResourceApiKeysV2 as ResourceApiKeys, type ResourceApiKeysV2Props as ResourceApiKeysProps } from "./ResourceApiKeysV2";
export { accountLastUsed } from "./service-accounts/last-used";
export { ServiceAccounts, type ServiceAccountsProps } from "./service-accounts/ServiceAccounts";

/**
 * Opens the access dialog for a page built with `@k2b/ui/v2` (its layout has `ui: "v2"`); resolves `true` when it
 * saved anything, also if the person then dropped the rest. The same props, draft, rules and saving as
 * `openAccessDialog` of `@k2b/cloud/access/ui`; the dialog is
 * a v2 `Dialog` in a v2 scope of its own, so it works from any island. A separate entry, so v1 pages load no v2.
 */
export const openAccessDialog = (props: AccessDialogProps): Promise<boolean> =>
  openDialog<boolean>((close) => {
    const abort = () => close(false);
    if (props.signal?.aborted) {
      abort();
      return null;
    }
    props.signal?.addEventListener("abort", abort, { once: true });
    onCleanup(() => props.signal?.removeEventListener("abort", abort));
    return <AccessDialogV2 {...props} close={close} />;
  });
