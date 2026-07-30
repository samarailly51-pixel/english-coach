import test from "node:test";
import assert from "node:assert/strict";
import {
  buildVoiceoverPrompt,
  composeVoiceoverText,
  estimateVoiceoverSeconds,
  formatVoiceoverForClipboard,
  normalizeVoiceoverResult,
  segmentVoiceoverCaptions,
} from "../modules/voiceover-core.mjs";

test("voiceover duration estimate follows spoken word count", () => {
  const script = Array.from({ length: 145 }, () => "word").join(" ");
  assert.equal(estimateVoiceoverSeconds(script), 60);
  assert.equal(estimateVoiceoverSeconds(""), 0);
});

test("voiceover captions are split into short readable segments", () => {
  const captions = segmentVoiceoverCaptions(
    "This is a short opening sentence. This second sentence has enough words to create another subtitle segment.",
    6,
  );
  assert.ok(captions.length >= 3);
  assert.ok(captions.every((caption) => caption.split(/\s+/).length <= 6));
});

test("backup prompt preserves source and creator settings", () => {
  const prompt = buildVoiceoverPrompt("今天分享三个提高效率的方法。", {
    style: "knowledge",
    audience: "professional",
    duration: 30,
  });
  assert.match(prompt, /今天分享三个提高效率的方法/);
  assert.match(prompt, /知识科普/);
  assert.match(prompt, /30 秒/);
  assert.match(prompt, /职场专业受众/);
});

test("voiceover results are normalized for rendering and clipboard use", () => {
  const result = normalizeVoiceoverResult({
    title: "Three Better Habits",
    hook: "Small changes can save hours.",
    script: "First, protect your focus. Second, group similar tasks. Finally, review what actually worked.",
    keywords: [{ english: "protect your focus", chinese: "保护专注力" }],
  }, "三个提高效率的方法", { style: "knowledge", duration: 30, audience: "global" });
  const clipboard = formatVoiceoverForClipboard(result);

  assert.equal(result.settings.duration, 30);
  assert.ok(result.captions.length > 0);
  assert.match(clipboard, /Three Better Habits/);
  assert.match(clipboard, /protect your focus — 保护专注力/);
});

test("spoken script includes the hook exactly once", () => {
  assert.equal(
    composeVoiceoverText({ hook: "Here is the truth.", script: "Here is the truth. Small habits matter." }),
    "Here is the truth. Small habits matter.",
  );
  assert.equal(
    composeVoiceoverText({ hook: "Here is the truth.", script: "Small habits matter." }),
    "Here is the truth.\n\nSmall habits matter.",
  );
});
