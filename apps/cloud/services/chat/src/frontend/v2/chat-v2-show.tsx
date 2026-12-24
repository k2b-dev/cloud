import { LocaleProvider } from "@k2b/ui";
import { createSignal, type JSX } from "solid-js";
import { render } from "solid-js/web";

/** What every v2 dialog view takes: whether it shows, and how it closes with or without a result. */
export type Shown<T> = { open: boolean; close: (value?: T) => void };

/**
 * Shows a dialog until it closes and resolves with what it closed with. The dialog closes first, so focus returns to
 * what opened it, and leaves the page after.
 */
export const show = <P, T>(locale: string, View: (props: P & Shown<T>) => JSX.Element, props: P): Promise<T | undefined> =>
  new Promise((resolve) => {
    const host = document.createElement("div");
    host.className = "k2-ui";
    host.style.display = "contents";
    document.body.append(host);
    const [open, setOpen] = createSignal(true);
    let stop = () => {};
    const close = (value?: T) => {
      if (!open()) return;
      setOpen(false);
      resolve(value);
      // the closing dialog keeps its part until it has gone; a second at most
      let frames = 60;
      const leave = () => {
        if (frames-- > 0 && host.querySelector('[data-k2-part="Dialog"]')) return void requestAnimationFrame(leave);
        stop();
        host.remove();
      };
      requestAnimationFrame(leave);
    };
    stop = render(
      () => (
        <LocaleProvider locale={locale}>
          <View {...props} open={open()} close={close} />
        </LocaleProvider>
      ),
      host,
    );
  });
