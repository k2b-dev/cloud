import type { CodePageData } from "@k2b/cloud/ssr/code-page";
import CodeProject from "@k2b/cloud/ssr/code-project";
import { Canvas } from "@k2b/ui/v2";

/**
 * One personal Code in Gustav › Code on v2: the shared Code page of `@k2b/cloud` (mockup cloud-dev/code-ueberall v4,
 * host Gustav), filling the main pane (`CodeProjectView`). Gustav adds no head, tabs or menu entries of its own: the
 * page's head names the Code with "Your Code" under it. The sidebar keeps "Code" marked, so no way back is needed on wide
 * screens; the phone's bar leads back to the list.
 */
export default function AssistantCodeProjectV2(props: { data: CodePageData; label: string }) {
  return (
    <Canvas label={props.label} height="fill">
      <CodeProject data={props.data} />
    </Canvas>
  );
}
