import type { CodePageData } from "@k2b/cloud/ssr/code-page";
import CodeProject from "@k2b/cloud/ssr/code-project";
import { useLocale } from "@k2b/ui";
import { Canvas, Pane } from "@k2b/ui/v2";
import { viewText } from "../code-overview-view";

/**
 * One personal Code in Gustav › Code on v2: the shared Code page of `@k2b/cloud` (mockup cloud-dev/code-ueberall v4,
 * host Gustav), filling the main pane. Gustav adds no head, tabs or menu entries of its own: the page's head names the
 * Code with "Your Code" under it. The sidebar keeps "Code" marked, so no way back is needed on wide screens; the
 * phone's bar leads back to the list.
 */
export default function AssistantCodeProjectV2(props: { data: CodePageData }) {
  const locale = useLocale();
  const label = () => props.data.owner.title || viewText(locale()).myCode;
  return (
    // On the phone the sidebar is out of sight: the way back to the list stands above the page's own head. Without a
    // Code to show (no access, Core cannot answer) the page has no head, so the way back names the Code itself.
    <Pane
      label={label()}
      back={{ label: viewText(locale()).myCode, href: "/app/assistant?code=1" }}
      ownHead={props.data.state.kind === "ready"}
    >
      <Canvas label={label()} height="fill">
        <CodeProject data={props.data} />
      </Canvas>
    </Pane>
  );
}
