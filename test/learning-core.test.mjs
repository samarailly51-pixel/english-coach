import test from "node:test";
import assert from "node:assert/strict";
import {
  CURRENT_STATE_VERSION,
  buildAdaptivePlan,
  calculateSkillScores,
  getAdaptiveFocus,
  migrateState,
  scheduleReview,
  validateBackupPayload,
} from "../modules/learning-core.mjs";

const defaults = {
  stateVersion: CURRENT_STATE_VERSION,
  dailyMinutes: "45",
  sessionsDone: 0,
  streakDays: 0,
  listeningChecks: 0,
  listeningBestScore: 0,
  pronunciationChecks: 0,
  pronunciationBestScore: 0,
  expressions: [],
  recordings: [],
  pronunciationHistory: [],
  voiceoverDrafts: [],
  dailyFlowDone: [],
  weeklyActivity: {},
  assessment: {
    completed: false,
    listening: 50,
    pronunciation: 50,
    response: 50,
    confidence: 50,
    assessedAt: "",
  },
  chatMessages: [{ role: "coach", text: "Hello" }],
};

test("migrateState upgrades legacy data without losing learning records", () => {
  const state = migrateState({
    sessionsDone: 4,
    expressions: [{ id: "one", text: "Could you repeat that?" }],
    assessment: { listening: 200, confidence: -10 },
  }, defaults);

  assert.equal(state.stateVersion, CURRENT_STATE_VERSION);
  assert.equal(state.sessionsDone, 4);
  assert.equal(state.expressions[0].id, "one");
  assert.equal(state.expressions[0].reviewEase, 2.5);
  assert.equal(state.assessment.listening, 100);
  assert.equal(state.assessment.confidence, 0);
});

test("migrateState sanitizes imported roles and constrains plan settings", () => {
  const state = migrateState({
    dailyMinutes: "999999",
    chatMessages: [{ role: 'coach" onclick="alert(1)', text: "Imported" }],
    voiceoverDrafts: [{
      id: "draft-1",
      source: "中文原稿",
      title: "My title",
      script: "A short English script for speaking.",
      stage: "ready",
      youtube: { titles: ["A Short Script"], hashtags: ["#English"] },
      settings: { style: "knowledge", duration: 180, audience: "global", format: "youtube_video" },
    }],
  }, defaults);

  assert.equal(state.dailyMinutes, defaults.dailyMinutes);
  assert.equal(state.chatMessages[0].role, "user");
  assert.equal(state.chatMessages[0].text, "Imported");
  assert.equal(state.voiceoverDrafts[0].id, "draft-1");
  assert.equal(state.voiceoverDrafts[0].settings.style, "knowledge");
  assert.equal(state.voiceoverDrafts[0].settings.format, "youtube_video");
  assert.equal(state.voiceoverDrafts[0].stage, "ready");
});

test("adaptive focus selects the learner's weakest evidenced skill", () => {
  const state = migrateState({
    assessment: {
      completed: true,
      listening: 30,
      pronunciation: 75,
      response: 70,
      confidence: 80,
    },
  }, defaults);

  const focus = getAdaptiveFocus(state);
  assert.equal(focus.primary.id, "listening");
  assert.ok(focus.primary.score < focus.secondary.score);
});

test("adaptive plan respects every supported daily duration", () => {
  for (const dailyMinutes of ["25", "45", "60", "90"]) {
    const state = migrateState({
      dailyMinutes,
      assessment: { completed: true, listening: 50, pronunciation: 50, response: 50, confidence: 50 },
    }, defaults);
    const plan = buildAdaptivePlan(state);
    const total = plan.reduce((sum, [minutes]) => sum + Number(minutes.replace("m", "")), 0);

    assert.equal(plan.length, 4);
    assert.equal(total, Number(dailyMinutes));
  }
});

test("real practice evidence gradually affects self-assessment scores", () => {
  const state = migrateState({
    assessment: { completed: true, listening: 40 },
    listeningChecks: 8,
    listeningBestScore: 90,
  }, defaults);
  const scores = calculateSkillScores(state);

  assert.ok(scores.listening > 40);
  assert.ok(scores.listening < 90);
});

test("spaced review resets failed material and expands mastered intervals", () => {
  const first = scheduleReview({ mastery: 0, reviewInterval: 0, reviewEase: 2.5 }, 5, "2026-07-30");
  const second = scheduleReview(first, 5, "2026-08-03");
  const failed = scheduleReview(second, 1, "2026-08-14");

  assert.equal(first.reviewInterval, 4);
  assert.ok(second.reviewInterval > first.reviewInterval);
  assert.equal(failed.reviewInterval, 1);
  assert.equal(failed.nextReviewDate, "2026-08-15");
});

test("backup validation accepts migrated state and rejects invalid audio", () => {
  const valid = validateBackupPayload({
    state: { sessionsDone: 2 },
    audio: [{ id: "rec-1", dataUrl: "data:audio/webm;base64,AA==" }],
  }, defaults);
  assert.equal(valid.state.sessionsDone, 2);
  assert.equal(valid.audio.length, 1);

  assert.throws(
    () => validateBackupPayload({ state: {}, audio: [{ id: "rec-1", dataUrl: "https://example.com/audio" }] }, defaults),
    /录音数据无效/,
  );
});
