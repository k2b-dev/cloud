import { methodColors } from "../tools-colors";

/**
 * The two marks of the webhook tester whose colour belongs to the data, so no stylesheet can hold it: it stands here as
 * a variable that webhook-tester.port.css reads. This file therefore imports nothing of v2.
 */
export type Sign = { icon: string; color?: string };

/** The method as a small code on a tint of its colour. */
export const Method = (props: { method: string }) => (
  <span class="wht-meth" data-port="" style={{ "--wht-m": methodColors[props.method] }}>
    {props.method}
  </span>
);

export const Mark = (props: { sign: Sign; size?: "24" | "40" }) => (
  <span class="wht-mark" data-port="" data-size={props.size} style={{ "--wht-c": props.sign.color }} aria-hidden="true">
    <i class={`ti ti-${props.sign.icon}`} />
  </span>
);
