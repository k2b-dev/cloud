import { onCleanup, onMount } from "solid-js";
import { connectHome } from "./home-interactions";

/** Moves the server-rendered choices of the landing page; renders nothing of its own. */
export default function HomeInteractions() {
  onMount(() => {
    const root = document.querySelector<HTMLElement>(".cloud-home");
    if (!root) return;
    onCleanup(connectHome(root));
    // the choices now move: tests wait for this
    root.dataset.home = "ready";
  });
  return null;
}
