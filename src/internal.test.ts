import { describe, expect, it } from "bun:test";
import { clipMiddle, errorMessage, MAX_EVENT_MESSAGE_CHARS, preview, tailItems, trimEventMessage, truncate } from "./internal";

describe("internal helpers", () => {
  it("truncates with stable edge-case behavior", () => {
    expect(truncate("abcdef", 6)).toBe("abcdef");
    expect(truncate("abcdef", 5)).toBe("ab...");
    expect(truncate("abcdef", 3)).toBe("...");
    expect(truncate("abcdef", 0)).toBe("");
  });

  it("clips the middle of a long text and keeps both ends", () => {
    const text = `START ${"x".repeat(1_000)} END`;
    const clipped = clipMiddle(text, 200);
    expect(clipped.length).toBeLessThanOrEqual(200);
    expect(clipped.startsWith("START ")).toBe(true);
    expect(clipped.endsWith(" END")).toBe(true);
    expect(clipped).toContain(`characters omitted`);
    const omitted = Number(/\[\.\.\. (\d+) characters omitted/.exec(clipped)?.[1]);
    expect(omitted + clipped.split(/\n\n\[\.\.\. \d+ characters omitted \.\.\.\]\n\n/).join("").length).toBe(text.length);
    expect(clipMiddle("short", 200)).toBe("short");
    expect(clipMiddle(text, 0)).toBe("");
    // Too small for the marker: fall back to the head.
    expect(clipMiddle(text, 10)).toBe("START x...");
  });

  it("does not split a surrogate pair when it clips", () => {
    const text = "😀".repeat(500);
    const clipped = clipMiddle(text, 101);
    expect(clipped.length).toBeLessThanOrEqual(101);
    expect(clipped).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });

  it("trims event messages to a fixed size", () => {
    expect(trimEventMessage("short")).toBe("short");
    expect(trimEventMessage("x".repeat(10_000))).toHaveLength(MAX_EVENT_MESSAGE_CHARS);
  });

  it("tails arrays and normalizes previews", () => {
    expect(tailItems([1, 2, 3], 2)).toEqual([2, 3]);
    expect(tailItems([1, 2, 3], 0)).toEqual([]);
    expect(preview("  hello\n\nworld  ")).toBe("hello world");
  });

  it("formats thrown and non-thrown errors", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("boom")).toBe("boom");
  });
});
