import { HttpScope } from "../chat-code/http-contracts";
import { chatOfCall } from "./chat-access";
import { ArtifactError, type ArtifactIdentity, user } from "./identity";

export async function authorizeRuntimeScope(input: unknown, identity: ArtifactIdentity) {
  const scope = HttpScope.parse(input);
  const actor = user(identity);
  if (scope.conversationId) {
    const chat = await chatOfCall(scope.conversationId, identity, "use");
    if (!chat || chat.archivedAt || (chat.allowedTools !== null && chat.allowedTools !== undefined))
      throw new ArtifactError("ACCESS_DENIED");
    scope.conversationId = chat.id;
  }
  if (!scope.conversationId) throw new ArtifactError("ACCESS_DENIED");
  return { scope, actor };
}
