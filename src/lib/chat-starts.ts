import { recordChatStartedEvent } from "@/lib/analytics/events";
import type { ChatMessage } from "@/lib/tools";

export async function recordChatStart(
  sessionId: string | undefined,
  messages: ChatMessage[],
  leadSourceUrl?: string | null,
): Promise<boolean> {
  const userMessages = messages.filter((message) => message.role === "user");
  if (!sessionId || userMessages.length !== 1) return false;
  const hasText = userMessages[0].parts.some(
    (part) => part.type === "text" && typeof part.text === "string" && part.text.trim().length > 0,
  );
  if (!hasText) return false;

  return recordChatStartedEvent({
    sessionId,
    leadSourceUrl,
  });
}
