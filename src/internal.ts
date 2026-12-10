export function truncate(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return "";
  }

  if (text.length <= maxChars) {
    return text;
  }

  if (maxChars <= 3) {
    return ".".repeat(maxChars);
  }

  return `${text.slice(0, maxChars - 3)}...`;
}

/** Keep the start and the end of a long text and say how much of the middle
 * is gone. An answer often states its summary first and its result last, so
 * cutting either end loses the part a reader needs. */
export function clipMiddle(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return "";
  }

  if (text.length <= maxChars) {
    return text;
  }

  const marker = (omitted: number) => `\n\n[... ${omitted} characters omitted ...]\n\n`;
  const kept = maxChars - marker(text.length).length;
  if (kept < 2) {
    return truncate(text, maxChars);
  }

  const headEnd = surrogateSafeEnd(text, Math.ceil(kept / 2));
  const tailStart = surrogateSafeStart(text, text.length - (kept - Math.ceil(kept / 2)));
  return `${text.slice(0, headEnd)}${marker(tailStart - headEnd)}${text.slice(tailStart)}`;
}

/** Event messages can carry child output or validation errors of any size. */
export const MAX_EVENT_MESSAGE_CHARS = 4_000;

export function trimEventMessage(message: string): string {
  return truncate(message, MAX_EVENT_MESSAGE_CHARS);
}

export function tailItems<T>(items: T[], maxItems: number): T[] {
  if (maxItems <= 0) {
    return [];
  }

  return items.slice(-maxItems);
}

export function preview(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= 160 ? clean : `${clean.slice(0, 157)}...`;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// A cut between the two halves of a surrogate pair leaves an invalid
// character that becomes U+FFFD or a \uD83D escape downstream.
function surrogateSafeEnd(text: string, index: number): number {
  const code = text.charCodeAt(index - 1);
  return index > 0 && code >= 0xd800 && code <= 0xdbff ? index - 1 : index;
}

function surrogateSafeStart(text: string, index: number): number {
  const code = text.charCodeAt(index);
  return index < text.length && code >= 0xdc00 && code <= 0xdfff ? index + 1 : index;
}
