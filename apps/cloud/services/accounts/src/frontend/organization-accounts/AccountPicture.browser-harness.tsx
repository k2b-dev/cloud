import { cloudAvatarImage } from "@k2b/cloud/account/ui";
import { LocaleProvider } from "@k2b/ui";
import { Bar, Button, RecordHead } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import { useAccountsMessages } from "../messages";
import { useAccountPictureChange } from "./account-picture";

/** The head of the record of a service account for a browser test, which answers the administration API itself. */
const ACCOUNT = { id: "0b2f5c7e-0000-4000-8000-0000000000bb", name: "Festplaner" };

function Head() {
  const messages = useAccountsMessages();
  const change = useAccountPictureChange(() => ACCOUNT);
  return (
    <Bar
      start={
        <RecordHead
          name={ACCOUNT.name}
          avatar={{ name: ACCOUNT.name, image: cloudAvatarImage({ kind: "service_account", userId: ACCOUNT.id }) }}
          kinds={["Service account"]}
        />
      }
      end={
        <Button icon="photo" onClick={() => void change()}>
          {messages().accountChangePicture}
        </Button>
      }
    />
  );
}

const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
render(
  () => (
    <LocaleProvider locale={document.documentElement.lang || "en"}>
      <Head />
    </LocaleProvider>
  ),
  host,
);
