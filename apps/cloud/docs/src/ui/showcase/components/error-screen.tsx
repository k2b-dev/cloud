import { Button, ErrorScreen, Text, useToast } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(ErrorScreen, {
  lead: "Replaces a page that could not open, says why, and leads on.",
  start: {
    code: "404",
    title: "This page does not exist",
    text: "It may have been moved or deleted.",
    main: "Go to the start page",
    second: "Search",
    foot: "",
    compact: false,
  },
  options: [
    "code",
    "title",
    "text",
    { name: "main", label: "Main way out" },
    { name: "second", label: "Second way out" },
    { name: "foot", values: { "": "None", words: "Words", invite: "Invitation" } },
    "compact",
  ],
  variants: {
    "Not found": {},
    "No access": {
      code: "403",
      title: "You cannot open this page",
      text: "Ask Lea Brandt for access to this project.",
      second: "Ask for access",
    },
    "Server error": {
      code: "500",
      title: "Something went wrong here",
      text: "Your last changes are saved. Try again in a moment.",
      main: "Try again",
      second: "Go to the start page",
      foot: "words",
    },
    Invitation: { foot: "invite" },
    Compact: { compact: true },
  },
  place: "pane",
  height: 520,
  example: (p) => {
    const toast = useToast();
    const ways = () => (
      <>
        <Button variant="primary" href="/">
          {p.main}
        </Button>
        {p.second && <Button href="/search">{p.second}</Button>}
      </>
    );
    return p.compact ? (
      <div style={{ width: "min(360px, 100% - 40px)", margin: "24px auto" }}>
        <ErrorScreen compact code={p.code} title={p.title} text={p.text} actions={ways()} />
      </div>
    ) : (
      <ErrorScreen
        code={p.code}
        title={p.title}
        text={p.text}
        actions={ways()}
        foot={
          p.foot === "words" ? (
            <Text type="meta" muted>
              Error number 7F3A21
            </Text>
          ) : p.foot === "invite" ? (
            <ErrorScreen.Invite
              icon="robot"
              label="Start the mini game"
              keys="Press Space to play"
              keyCap="Space"
              touch="Tap to play"
              onClick={() => toast("Your game starts here")}
            />
          ) : undefined
        }
      />
    );
  },
});
