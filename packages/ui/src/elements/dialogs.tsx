import { isComposingKey } from "@k2b/stdlib/browser";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../intl/locale";
import { Button } from "../v2/button";
import { Field, Input } from "../v2/controls";
import { type ConfirmOptions, Dialog, overlayParent } from "../v2/overlays";
import { elementHost, emit, german, locale } from "./host";

export function confirm(title: string, options: Partial<Omit<ConfirmOptions, "title">> = {}) {
  const de = german(document.documentElement);
  return Dialog.confirm({ title, confirm: de ? "Bestätigen" : "Confirm", cancel: de ? "Abbrechen" : "Cancel", ...options });
}

export type PromptOptions = { value?: string; label?: string; confirm?: string; cancel?: string; required?: boolean };
export function prompt(title: string, options: PromptOptions = {}): Promise<string | null> {
  const parent = overlayParent(),
    de = german(parent);
  const host = document.createElement("div");
  host.className = "k2-ui";
  parent.append(host);
  let settle: (value: string | null) => void = () => {};
  const answer = new Promise<string | null>((resolve) => {
    settle = resolve;
  });
  const [value, setValue] = createSignal(options.value ?? "");
  const invalid = () => options.required && !value().trim();
  const cancel = () => settle(null);
  const save = () => {
    if (!invalid()) settle(value());
  };
  const dispose = render(
    () => (
      <LocaleProvider locale={locale(parent)}>
        <Dialog
          open
          title={title}
          onOpenChange={(v) => {
            if (!v) cancel();
          }}
          foot={
            <>
              <Button variant="ghost" onClick={cancel}>
                {options.cancel ?? (de ? "Abbrechen" : "Cancel")}
              </Button>
              <Button variant="primary" disabled={invalid()} onClick={save}>
                {options.confirm ?? (de ? "Übernehmen" : "OK")}
              </Button>
            </>
          }
        >
          <Field label={options.label}>
            <Input
              autofocus
              label={options.label ?? title}
              value={value()}
              onInput={setValue}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !isComposingKey(e)) {
                  e.preventDefault();
                  save();
                }
              }}
            />
          </Field>
        </Dialog>
      </LocaleProvider>
    ),
    host,
  );
  return answer.finally(() => {
    dispose();
    host.remove();
  });
}
export function dialogElement() {
  return class extends elementHost() {
    visible?: (open: boolean) => void;
    returnValue = "";
    get open() {
      return this.hasAttribute("open");
    }
    set open(next: boolean) {
      this.toggleAttribute("open", next);
    }
    showModal() {
      this.returnValue = "";
      this.open = true;
    }
    close(value = "") {
      this.returnValue = value;
      this.open = false;
    }
    override attributeChangedCallback(name?: string) {
      if (name === "open" && this.visible) {
        this.visible(this.open);
        if (!this.open) emit(this, "close", this.returnValue);
      } else super.attributeChangedCallback();
    }
    override unmount() {
      this.visible = undefined;
      super.unmount();
    }
    override view() {
      const [open, set] = createSignal(this.open);
      this.visible = set;
      const foot = this.items.filter((el) => el.slot === "footer");
      const content = this.source.filter((node) => !(node instanceof HTMLElement && node.slot === "footer"));
      const close = () => this.close();
      return (
        <Dialog
          open={open()}
          title={this.title || this.label}
          onOpenChange={(v) => {
            if (!v) close();
          }}
          foot={foot.length ? foot : <Button onClick={close}>{german(this) ? "Schließen" : "Close"}</Button>}
        >
          <div class="k2-dialog-content">{content}</div>
        </Dialog>
      );
    }
  };
}
