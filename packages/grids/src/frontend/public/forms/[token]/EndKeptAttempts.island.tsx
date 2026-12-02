import { onMount } from "solid-js";
import { dropKeptAttempts } from "../../../_components/forms/kept-attempt-storage";

/** A link that opens no form any more can finish no send: this tab forgets what it kept for one. */
export default function EndKeptAttempts() {
  onMount(() => dropKeptAttempts());
  return null;
}
