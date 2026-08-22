import test from "node:test";
import assert from "node:assert/strict";
import {
  buildVoiceoverPrompt,
  buildSrt,
  composeVoiceoverText,
  estimateVoiceoverSeconds,
  formatVoiceoverForClipboard,
  formatYouTubePackage,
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
    format: "youtube_short",
  });
  assert.match(prompt, /今天分享三个提高效率的方法/);
  assert.match(prompt, /知识科普/);
  assert.match(prompt, /30 秒/);
  assert.match(prompt, /职场专业受众/);
  assert.match(prompt, /YouTube Shorts/);
});

test("voiceover results are normalized for rendering and clipboard use", () => {
  const result = normalizeVoiceoverResult({
    title: "Three Better Habits",
    hook: "Small changes can save hours.",
    script: "First, protect your focus. Second, group similar tasks. Finally, review what actually worked.",
    keywords: [{ english: "protect your focus", chinese: "保护专注力" }],
    youtube: {
      titles: ["Three Habits That Save Time"],
      description: "Three practical habits for a calmer workday.",
      thumbnailText: "SAVE MORE TIME",
      hashtags: ["#Productivity"],
      callToAction: "Which one will you try?",
    },
  }, "三个提高效率的方法", { style: "knowledge", duration: 30, audience: "global", format: "youtube_short" });
  const clipboard = formatVoiceoverForClipboard(result);

  assert.equal(result.settings.duration, 30);
  assert.ok(result.captions.length > 0);
  assert.match(clipboard, /Three Better Habits/);
  assert.match(clipboard, /protect your focus — 保护专注力/);
  assert.equal(result.settings.format, "youtube_short");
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

test("YouTube package and SRT exports are production-ready text", () => {
  const result = normalizeVoiceoverResult({
    title: "A Better Way to Focus",
    hook: "Your calendar is not the real problem.",
    script: "Your calendar is not the real problem. The real problem is switching tasks too often. Protect one quiet hour and notice the difference.",
    youtube: {
      titles: ["Stop Switching Tasks", "One Quiet Hour"],
      description: "A simple way to protect your attention.",
      thumbnailText: "STOP SWITCHING",
      hashtags: ["#Focus", "#Productivity"],
      callToAction: "What distracts you most?",
    },
    chapters: [{ seconds: 0, title: "Why focus breaks" }],
  }, "专注力", { style: "knowledge", duration: 180, audience: "global", format: "youtube_video" });
  const youtubePackage = formatYouTubePackage(result);
  const srt = buildSrt(result);

  assert.match(youtubePackage, /TITLE OPTIONS/);
  assert.match(youtubePackage, /THUMBNAIL TEXT/);
  assert.match(youtubePackage, /0:00 Why focus breaks/);
  assert.match(srt, /00:00:00,000 -->/);
  assert.match(srt, /Your calendar/);
});
