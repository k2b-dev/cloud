### German Mail errors carried Mail's English sentences

- **What happened:** A failed Mail request with `BAD_INPUT` showed "Die Eingabe ist ungültig:" followed by the
  service's English sentence, such as "The source message has no reply recipient". People who use Mail in German
  read half a German and half an English message.
- **Root cause:** `localizeMailError` appended every `BAD_INPUT` detail to its German prefix. About 300 places in
  Mail reject input with an English sentence, so no list of translations could keep up. Connection failures need the
  mail server's own answer, and that answer travelled in the same English sentence.
- **Error class:** A localizer appends a service's untranslated text to a translated prefix, so one message mixes
  two languages.
- **Guard:** In German, `BAD_INPUT` shows one catalog text (`invalidInput`) and never the service's sentence; the
  English API message keeps it. Connection failures carry their reason and each failed transport's answer from
  its mail server as data (`providerConnectionFailure`). Every locale, English too, names the reason in its own
  words, then the answer, labelled as the server's; the code stays `BAD_INPUT`. A refused server name has no
  answer, so its reason says whether the name is invalid, not found or not public. A rejection that is already in
  the request's language says so (`localizedRejection`). `error-messages.test.ts` checks German messages for
  several English sentences, and `public-resource-boundary.test.ts` checks connection failures and refused server
  names through the API in German and in English.
