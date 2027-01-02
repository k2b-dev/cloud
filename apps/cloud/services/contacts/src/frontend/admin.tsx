import type { AuthContext } from "@k2b/cloud/server";
import { auth, getLocale } from "@k2b/cloud/server";
import { AdminLayout, adminNavigation } from "@k2b/cloud/ssr";
import { ssr } from "../config";
import { contactsService } from "../service";
import { projectBooks } from "../service/public-resources";
import AdminBooks from "./_components/AdminBooks.island";
import { pagesMessages } from "./pages-messages";

const PER_PAGE = 100;

export default ssr<AuthContext>(async (c) => {
  const { t } = pagesMessages.resolve([getLocale(c)]);
  const search = (c.req.query("search") ?? "").trim();
  const pageRaw = Number.parseInt(c.req.query("page") ?? "1", 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;

  const [booksResult, summaryResult] = await Promise.all([
    contactsService.book.admin.list({
      caller: auth.getCaller(c),
      pagination: { page, perPage: PER_PAGE },
      filter: { query: search || undefined },
    }),
    contactsService.book.admin.summary({ caller: auth.getCaller(c), filter: { query: search || undefined } }),
  ]);
  if (!booksResult.ok || !summaryResult.ok) return ssr.error(c, 403);
  const books = booksResult.data;
  const summary = summaryResult.data;
  const publicBooks = await projectBooks(books.items);

  return () => (
    <AdminLayout c={c} title={t.adminTitle} ui="v2">
      <AdminBooks
        nav={adminNavigation(c)}
        rows={publicBooks.map(({ id, name, description, contactCount, permissionCount }) => ({
          id,
          name,
          description,
          contactCount,
          permissionCount,
        }))}
        summary={summary}
        search={search}
        page={books.page}
        totalPages={Math.ceil(books.total / books.perPage)}
      />
    </AdminLayout>
  );
});
