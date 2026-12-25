import { clipboard } from "@k2b/stdlib/browser";
import { useLocale, useToast } from "@k2b/ui/v2";
import { toolMessages } from "./messages";

/** Copies a tool's result and says so in a toast ("Kopiert", or "Nicht kopiert" when the browser refused). */
export const useToolCopy = () => {
  const locale = useLocale();
  const toast = useToast();
  return async (text: string) => {
    const t = toolMessages.resolve([locale()]).t;
    try {
      await clipboard.copy(text);
      toast(t.copied, { status: "ok" });
    } catch {
      toast(t.notCopied, { status: "bad" });
    }
  };
};
