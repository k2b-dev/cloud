import { type AuthContext, auth, getLocale, getTimeZone } from "@k2b/cloud/server";
import { Layout, requestPath } from "@k2b/cloud/ssr";
import { ssr } from "../config";
import { DirectoryOptions } from "../directory";
import { loadGeoAvailability } from "../geo-caller";
import { contactPermissions } from "../permissions";
import { contactsService } from "../service";
import { directoryContact } from "../service/directory";
import { captureContactLiveCursor } from "../service/live";
import { resolvePublicIds } from "../service/public-resources";
import ContactsLiveEvents from "./_components/ContactsLiveEvents.island";
import Directory from "./_components/Directory.island";
import { directoryContext, directoryRoute, root } from "./directory-route";
import { resolveSelectedContact } from "./page-data";
import { pagesMessages } from "./pages-messages";

export default ssr<AuthContext>(async (c) => {
  const { person } = auth.getCaller(c);
  if (!person) return ssr.error(c, 403);
  const { t } = pagesMessages.resolve([getLocale(c)]);
  const caller = { actor: c.get("actor"), accessSubject: c.get("accessSubject") };
  const href = requestPath(c);
  const route = directoryRoute(href);
  const filters = DirectoryOptions.safeParse(route.filters);
  if (!filters.success) return ssr.error(c, 404);
  const initialCursor = await captureContactLiveCursor();
  const permissions = contactPermissions(c);
  const geo = loadGeoAvailability(c);
  const bookIds = [route.selected?.bookId, route.filters.book].filter((id) => id !== undefined);
  const [nav, page, resolved] = await Promise.all([
    contactsService.directory.navigation(caller),
    contactsService.directory.page(caller, filters.data),
    resolvePublicIds("books", bookIds),
  ]);
  if (!nav.ok || !page.ok) return ssr.error(c, 403);
  const book = nav.data.books.find((b) => b.id === route.filters.book);
  if (!resolved) return ssr.error(c, 404);
  if (route.filters.book && !book) return ssr.error(c, 403, { description: t.askAdminDescription });
  const [bookId] = resolved;
  const selected =
    route.selected && bookId
      ? await resolveSelectedContact({ ...caller, contacts: [], resource: { bookId, permissions }, contactId: route.selected.contactId })
      : null;
  if (route.selected && !selected) return ssr.error(c, 404);
  const [contact, availability] = await Promise.all([selected ? directoryContact(selected, caller.accessSubject) : null, geo]);
  return () => (
    <Layout
      c={c}
      fullPage
      fullWidth
      ui="v2"
      context={directoryContext(book?.id, contact?.id)}
      title={[
        { title: t.breadcrumbStart, href: "/" },
        { title: t.breadcrumbContacts, href: root },
      ]}
    >
      <ContactsLiveEvents scope={{ kind: "all" }} initialCursor={initialCursor} directory />
      <Directory
        href={href}
        navigation={nav.data}
        firstPage={page.data}
        initialContact={contact}
        userId={person.id}
        timeZone={getTimeZone(c)}
        availability={availability}
      />
    </Layout>
  );
});
