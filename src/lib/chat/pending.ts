/**
 * The first message of a chat started on the new-chat page. The page creates
 * the conversation, stores the text here and navigates; the conversation page
 * takes it once and sends it. Kept in sessionStorage so a reload in between
 * doesn't lose it.
 */
const KEY = 'realyze:pending:'

export function setPendingMessage(conversationId: string, text: string) {
  try {
    sessionStorage.setItem(KEY + conversationId, text)
  } catch {
    // Storage blocked: the chat opens empty and the user types the message again.
  }
}

/** Reads without removing, so React's double-invoked initialisers see the same value. */
export function pendingMessage(conversationId: string): string | undefined {
  try {
    return sessionStorage.getItem(KEY + conversationId) ?? undefined
  } catch {
    return undefined
  }
}

export function clearPendingMessage(conversationId: string) {
  try {
    sessionStorage.removeItem(KEY + conversationId)
  } catch {
    // Nothing stored.
  }
}
