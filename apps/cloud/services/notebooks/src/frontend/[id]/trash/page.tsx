import type { AuthContext } from "@k2b/cloud/server";
import { ssr } from "../../../config";
import { renderTrashPage } from "./trash-page";

/** The trash of a notebook: `/app/notebooks/<id>/trash`. */
export default ssr<AuthContext>(async (c) => (await renderTrashPage(c, null)) ?? ssr.error(c, 404));
