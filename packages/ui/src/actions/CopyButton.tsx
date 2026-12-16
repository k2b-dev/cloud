import { copyToClipboard } from "@k2b/stdlib/browser";
import { createSignal, type JSX, onCleanup, splitProps } from "solid-js";
import { toast } from "../feedback/toast";
import { useUiMessages } from "../intl/messages";
import { Button, type ButtonProps } from "./Button";

export type CopyButtonValue = { text: string; value?: string } | { text?: string; value: string };

export type CopyButtonProps = CopyButtonValue &
  Omit<ButtonProps, "children" | "onClick"> & {
    label?: string;
    copiedLabel?: string;
    iconOnly?: boolean;
    onCopied?: () => void;
    onCopyError?: (error: unknown) => void;
    resetAfter?: number;
  };

export async function copyText(
  text: string,
  onCopyError?: (error: unknown) => void,
  copy: (text: string) => Promise<void> = copyToClipboard,
): Promise<void> {
  try {
    await copy(text);
  } catch (error) {
    onCopyError?.(error);
    throw error;
  }
}

export function CopyButton(props: CopyButtonProps): JSX.Element {
  const messages = useUiMessages();
  const [local, rest] = splitProps(props, [
    "class",
    "copiedLabel",
    "disabled",
    "iconOnly",
    "label",
    "loading",
    "loadingLabel",
    "onCopied",
    "onCopyError",
    "resetAfter",
    "size",
    "text",
    "type",
    "value",
    "variant",
  ]);
  const [copied, setCopied] = createSignal(false);
  let resetTimer: ReturnType<typeof setTimeout> | undefined;

  onCleanup(() => {
    if (resetTimer) clearTimeout(resetTimer);
  });

  const copy = async () => {
    // `copyText` reports through `onCopyError` and then rethrows so direct
    // callers can await it. The click handler is not awaited by anyone, so it
    // has to absorb the rejection here — otherwise a denied clipboard
    // permission surfaces as an unhandled rejection despite `onCopyError`.
    try {
      await copyText(local.text ?? local.value ?? "", local.onCopyError);
    } catch {
      setCopied(false);
      if (!local.onCopyError) toast.error(messages().notCopied);
      return;
    }
    setCopied(true);
    if (iconOnly() && !local.onCopied) toast.success(messages().copied);
    local.onCopied?.();
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => setCopied(false), local.resetAfter ?? 2000);
  };

  const copyLabel = () => local.label ?? messages().copy;
  const copiedLabel = () => local.copiedLabel ?? messages().copied;
  const visibleLabel = () => (copied() ? copiedLabel() : copyLabel());
  const icon = () => (copied() ? "ti ti-check" : "ti ti-copy");
  const iconOnly = () => local.iconOnly ?? local.label === undefined;
  // Copied often flashes into a row next to a field; the other label, drawn hidden by CSS, keeps the button's width.
  const hiddenLabel = () => (copied() ? copyLabel() : copiedLabel());
  const announcement = () => (
    <span class="k2b-sr-only" aria-live="polite">
      {copied() && (!iconOnly() || local.onCopied) ? visibleLabel() : ""}
    </span>
  );
  const button = (tooltip?: string) => (
    <Button
      {...rest}
      tooltip={tooltip}
      disabled={local.disabled}
      loading={local.loading}
      loadingLabel={local.loadingLabel}
      type={local.type ?? "button"}
      class={`k2b-copy-button ${local.class ?? ""}`}
      size={local.size ?? "sm"}
      variant={local.variant ?? "ghost"}
      aria-label={iconOnly() ? visibleLabel() : undefined}
      onClick={copy}
    >
      <i class={icon()} aria-hidden="true" />
      {!iconOnly() && (
        <span class="k2b-copy-button__label" data-reserve={hiddenLabel()}>
          <span>{visibleLabel()}</span>
        </span>
      )}
    </Button>
  );

  return (
    <>
      {button(iconOnly() ? visibleLabel() : undefined)}
      {announcement()}
    </>
  );
}

export default CopyButton;
