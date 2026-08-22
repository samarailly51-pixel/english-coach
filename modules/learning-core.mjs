import { normalizeVoiceoverResult } from "./voiceover-core.mjs";

export const CURRENT_STATE_VERSION = 9;

const assessmentDefaults = {
  completed: false,
  listening: 50,
  pronunciation: 50,
  response: 50,
  confidence: 50,
  assessedAt: "",
};

function clamp(value, min = 0, max = 100) {
  return Math.max(min, Math.min(max, Number(value) || 0));
}

function validArray(value, fallback = []) {
  return Array.isArray(value) ? value : fallback;
}

function cleanString(value, maxLength = 4_000) {
  return typeof value === "string" ? value.slice(0, maxLength) : "";
}

function blendScore(baseline, observed, evidenceCount) {
  const weight = Math.min(0.7, Math.max(0, Number(evidenceCount) || 0) * 0.08);
  return Math.round(clamp(baseline) * (1 - weight) + clamp(observed) * weight);
}

function cleanPronunciationAttempt(item) {
  if (!item || typeof item !== "object") return null;
  return {
    ...item,
    score: clamp(item.score),
    completeness: clamp(item.completeness),
    accuracyScore: clamp(item.accuracyScore),
    fluencyScore: clamp(item.fluencyScore),
    prosodyScore: item.prosodyScore == null ? null : clamp(item.prosodyScore),
    transcript: cleanString(item.transcript),
    target: cleanString(item.target),
    provider: item.provider === "azure" ? "azure" : "browser",
    issues: validArray(item.issues)
      .filter((issue) => issue && typeof issue === "object")
      .slice(0, 100)
      .map((issue) => ({
        type: cleanString(issue.type, 80),
        expected: cleanString(issue.expected, 160),
        heard: cleanString(issue.heard, 160),
        accuracyScore: clamp(issue.accuracyScore),
        weakPhonemes: cleanString(issue.weakPhonemes, 320),
      })),
  };
}

export function migrateState(input, defaults) {
  const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const state = {
    ...defaults,
    ...source,
    stateVersion: CURRENT_STATE_VERSION,
    assessment: {
      ...assessmentDefaults,
      ...(source.assessment && typeof source.assessment === "object" ? source.assessment : {}),
    },
  };

  state.assessment.listening = clamp(state.assessment.listening);
  state.assessment.pronunciation = clamp(state.assessment.pronunciation);
  state.assessment.response = clamp(state.assessment.response);
  state.assessment.confidence = clamp(state.assessment.confidence);
  state.targetBand = ["6.5", "7.0", "7.5", "8.0"].includes(String(state.targetBand)) ? String(state.targetBand) : defaults.targetBand;
  state.dailyMinutes = ["25", "45", "60", "90"].includes(String(state.dailyMinutes)) ? String(state.dailyMinutes) : defaults.dailyMinutes;
  state.expressions = validArray(state.expressions)
    .filter((item) => item && typeof item === "object")
    .slice(0, 500)
    .map((item) => ({
      ...item,
      id: cleanString(item.id, 160),
      type: ["sentence", "word", "mistake"].includes(item.type) ? item.type : "sentence",
      text: cleanString(item.text),
      improved: cleanString(item.improved),
      note: cleanString(item.note),
      category: cleanString(item.category, 160),
      keywords: validArray(item.keywords).map((word) => cleanString(word, 80)).filter(Boolean).slice(0, 12),
      mastery: clamp(item.mastery, 0, 10),
      reviewCount: clamp(item.reviewCount, 0, 10_000),
      reviewEase: Math.max(1.3, Math.min(3.5, Number(item.reviewEase || 2.5))),
      reviewInterval: clamp(item.reviewInterval, 0, 3_650),
      reviewedDate: cleanString(item.reviewedDate, 10),
      nextReviewDate: cleanString(item.nextReviewDate, 10),
    }));
  state.recordings = validArray(state.recordings)
    .filter((item) => item && typeof item === "object")
    .slice(0, 100)
    .map((item) => ({
      ...item,
      id: cleanString(item.id, 160),
      prompt: cleanString(item.prompt),
      note: cleanString(item.note),
      dateLabel: cleanString(item.dateLabel, 160),
      durationMs: clamp(item.durationMs, 0, 60 * 60 * 1_000),
    }));
  state.voiceoverDrafts = validArray(state.voiceoverDrafts)
    .filter((item) => item && typeof item === "object")
    .slice(0, 20)
    .map((item) => ({
      ...normalizeVoiceoverResult(item, item.source, item.settings),
      id: cleanString(item.id, 160),
      createdAt: Math.max(0, Number(item.createdAt) || 0),
    }));
  state.pronunciationHistory = validArray(state.pronunciationHistory)
    .map(cleanPronunciationAttempt)
    .filter(Boolean)
    .slice(0, 100);
  state.lastPronunciationAttempt = cleanPronunciationAttempt(state.lastPronunciationAttempt);
  state.dailyFlowDone = validArray(state.dailyFlowDone).map((item) => cleanString(item, 80)).filter(Boolean);
  state.chatMessages = validArray(state.chatMessages, defaults.chatMessages)
    .filter((message) => message && typeof message === "object")
    .slice(-50)
    .map((message) => ({
      role: message.role === "coach" ? "coach" : "user",
      text: cleanString(message.text),
      translation: cleanString(message.translation),
      pending: Boolean(message.pending),
      correction: message.correction && typeof message.correction === "object"
        ? {
            original: cleanString(message.correction.original),
            improved: cleanString(message.correction.improved),
            explanation: cleanString(message.correction.explanation),
          }
        : null,
      usefulExpressions: validArray(message.usefulExpressions)
        .filter((item) => item && typeof item === "object")
        .slice(0, 4)
        .map((item) => ({ text: cleanString(item.text), meaning: cleanString(item.meaning) })),
    }));
  state.weeklyActivity = state.weeklyActivity && typeof state.weeklyActivity === "object" ? state.weeklyActivity : {};
  return state;
}

export function calculateSkillScores(state) {
  const baseline = { ...assessmentDefaults, ...(state.assessment || {}) };
  const activity = Object.values(state.weeklyActivity || {}).reduce(
    (total, day) => {
      total.speaking += Number(day?.speakingAnalyses || 0) + Number(day?.recordings || 0) + Number(day?.chatTurns || 0);
      total.listening += Number(day?.listeningPlays || 0) + Number(day?.dictationChecks || 0);
      return total;
    },
    { speaking: 0, listening: 0 },
  );

  const listeningObserved = Number(state.listeningBestScore || baseline.listening);
  const pronunciationObserved = Number(state.pronunciationBestScore || baseline.pronunciation);
  const responseObserved = clamp(42 + activity.speaking * 3 + Number(state.sessionsDone || 0) * 2);
  const confidenceObserved = clamp(40 + Number(state.sessionsDone || 0) * 3 + Number(state.streakDays || 0) * 2);

  return {
    listening: blendScore(baseline.listening, listeningObserved, Number(state.listeningChecks || 0)),
    pronunciation: blendScore(baseline.pronunciation, pronunciationObserved, Number(state.pronunciationChecks || 0)),
    response: blendScore(baseline.response, responseObserved, activity.speaking),
    confidence: blendScore(baseline.confidence, confidenceObserved, Number(state.sessionsDone || 0)),
  };
}

export function getAdaptiveFocus(state) {
  const scores = calculateSkillScores(state);
  const areas = [
    {
      id: "listening",
      label: "关键词听辨",
      score: scores.listening,
      action: "先听后写，重点记录漏掉的关键词，再做一轮不看文本复述。",
    },
    {
      id: "pronunciation",
      label: "发音与节奏",
      score: scores.pronunciation,
      action: "慢速跟读薄弱词，再用自然语速完整复述同一句。",
    },
    {
      id: "response",
      label: "即时回应",
      score: scores.response,
      action: "用短句完成两轮真实对话，每轮至少主动追问一次。",
    },
    {
      id: "confidence",
      label: "开口信心",
      score: scores.confidence,
      action: "连续说 60 秒，不中断纠错；结束后只修改一个关键问题。",
    },
  ].sort((a, b) => a.score - b.score);

  return { primary: areas[0], secondary: areas[1], scores, areas };
}

export function buildAdaptivePlan(state) {
  const minutes = Math.max(20, Number(state.dailyMinutes) || 45);
  const { primary, secondary } = getAdaptiveFocus(state);
  const blocks = [
    Math.max(4, Math.round(minutes * 0.16)),
    Math.max(7, Math.round(minutes * 0.36)),
    Math.max(6, Math.round(minutes * 0.28)),
  ];
  const used = blocks.reduce((sum, value) => sum + value, 0);
  blocks.push(minutes - used);

  return [
    [`${blocks[0]}m`, "启动与复习", "复习昨天最薄弱的一句，慢速说准后再恢复自然语速。"],
    [`${blocks[1]}m`, `主练：${primary.label}`, primary.action],
    [`${blocks[2]}m`, `迁移：${secondary.label}`, secondary.action],
    [`${blocks[3]}m`, "输出与复盘", "完成一次无提示输出，记录一个进步点和明天唯一要修正的问题。"],
  ];
}

function addDays(dateKey, days) {
  const date = new Date(`${dateKey}T12:00:00`);
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function scheduleReview(item, quality, today) {
  const grade = [1, 3, 5].includes(Number(quality)) ? Number(quality) : 3;
  const previousInterval = Math.max(0, Number(item.reviewInterval || 0));
  const previousEase = Math.max(1.3, Number(item.reviewEase || 2.5));
  let interval;
  let ease;

  if (grade === 1) {
    interval = 1;
    ease = Math.max(1.3, previousEase - 0.2);
  } else if (!previousInterval) {
    interval = grade === 5 ? 4 : 2;
    ease = previousEase + (grade === 5 ? 0.1 : 0);
  } else {
    interval = Math.max(2, Math.round(previousInterval * (grade === 5 ? previousEase + 0.25 : previousEase)));
    ease = Math.max(1.3, previousEase + (grade === 5 ? 0.1 : -0.05));
  }

  const masteryDelta = grade === 1 ? -1 : grade === 5 ? 2 : 1;
  return {
    ...item,
    reviewedDate: today,
    reviewCount: (Number(item.reviewCount) || 0) + 1,
    mastery: Math.max(0, Math.min(10, (Number(item.mastery) || 0) + masteryDelta)),
    reviewEase: Number(ease.toFixed(2)),
    reviewInterval: interval,
    nextReviewDate: addDays(today, interval),
  };
}

export function validateBackupPayload(payload, defaults) {
  if (!payload || typeof payload !== "object" || !payload.state || typeof payload.state !== "object") {
    throw new Error("备份文件格式不正确");
  }
  const audio = Array.isArray(payload.audio) ? payload.audio : [];
  if (audio.length > 100) throw new Error("备份中的录音数量异常");
  for (const item of audio) {
    if (
      !item ||
      typeof item.id !== "string" ||
      item.id.length > 160 ||
      !/^[a-z0-9._-]+$/i.test(item.id) ||
      typeof item.dataUrl !== "string" ||
      !item.dataUrl.startsWith("data:audio/")
    ) {
      throw new Error("备份中的录音数据无效");
    }
  }
  return { state: migrateState(payload.state, defaults), audio };
}
