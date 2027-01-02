import { i18n } from "@k2b/stdlib";

const catalog = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      openai_api_disabled: "The OpenAI-compatible API is turned off. Contact an administrator.",
      invalid_api_key:
        "Use a valid API key: of one of your service accounts that may use your AI models, or of a service account of your organization.",
      model_not_found: "This model is unavailable or you do not have access to it.",
      invalid_request: "The request does not match the supported chat completion format.",
      unsupported_content:
        "Only text messages with system, developer, user or assistant roles are supported. Tool calls are not supported.",
      unsupported_parameter: "This parameter is not supported. This API gives access to the models only.",
      context_length_exceeded: "Your messages exceed this model's context window. Shorten them and try again.",
      request_too_large: "The request body exceeds the limit derived from your available models' context windows.",
      ai_disabled: "AI is turned off. Contact an administrator.",
      insufficient_quota:
        "Your Assistant usage limit is reached, or your usage could not be measured. Wait for the reset or contact an administrator.",
      too_many_concurrent_requests: "You have too many simultaneous requests. Wait for a request to finish and try again.",
      rate_limit_exceeded: "Too many requests. Wait and try again.",
      upstream_error: "The model provider could not complete your request. Try again later.",
      internal_error: "Cloud could not process your request. Try again later.",
      not_found: "This OpenAI-compatible API route does not exist.",
    },
    de: {
      openai_api_disabled: "Die OpenAI-kompatible API ist ausgeschaltet. Die Administration kontaktieren.",
      invalid_api_key:
        "Einen gültigen API-Schlüssel verwenden: von einem eigenen Dienstkonto, das die eigenen KI-Modelle nutzen darf, oder von einem Dienstkonto der Organisation.",
      model_not_found: "Dieses Modell ist nicht verfügbar oder für dieses Konto nicht freigegeben.",
      invalid_request: "Die Anfrage entspricht nicht dem unterstützten Format für Chat-Vervollständigungen.",
      unsupported_content:
        "Nur Textnachrichten mit den Rollen system, developer, user oder assistant werden unterstützt. Werkzeugaufrufe werden nicht unterstützt.",
      unsupported_parameter: "Dieser Parameter wird nicht unterstützt. Diese API gibt nur Zugriff auf die Modelle.",
      context_length_exceeded:
        "Die Nachrichten überschreiten das Kontextfenster dieses Modells. Die Nachrichten kürzen und erneut versuchen.",
      request_too_large: "Die Anfrage überschreitet die Größenbegrenzung, die sich aus den Kontextfenstern der verfügbaren Modelle ergibt.",
      ai_disabled: "KI ist ausgeschaltet. Die Administration kontaktieren.",
      insufficient_quota:
        "Das Nutzungslimit im Assistenten ist erreicht oder die Nutzung konnte nicht gemessen werden. Auf das Zurücksetzen warten oder die Administration kontaktieren.",
      too_many_concurrent_requests: "Zu viele gleichzeitige Anfragen. Sobald eine Anfrage beendet ist, erneut versuchen.",
      rate_limit_exceeded: "Zu viele Anfragen. Kurz warten und erneut versuchen.",
      upstream_error: "Der Modellanbieter konnte die Anfrage nicht abschließen. Bitte später erneut versuchen.",
      internal_error: "Cloud konnte die Anfrage nicht verarbeiten. Bitte später erneut versuchen.",
      not_found: "Diese Route der OpenAI-kompatiblen API existiert nicht.",
    },
  },
});

export type OpenAiErrorCode = keyof ReturnType<typeof catalog.resolve>["t"];
export const openAiApiMessages = (locale: string) => catalog.resolve([locale]).t;
export const checkOpenAiApiMessages = () => catalog.check();
