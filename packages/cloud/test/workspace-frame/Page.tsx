import type { ComponentProps } from "solid-js";
import Layout from "../../src/ssr/Layout";
import Frame from "./Frame.island";

/** A v2 page whose Workspace is one island in the real Layout, which reads the app's workspace cookie. */
export const Page = (props: { c: ComponentProps<typeof Layout>["c"] }) => (
  <Layout c={props.c} ui="v2" fullPage title={[{ title: "Start", href: "/" }, { title: "Auftrag" }]}>
    <Frame />
  </Layout>
);
