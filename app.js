import {
  CURRENT_STATE_VERSION,
  buildAdaptivePlan,
  calculateSkillScores,
  getAdaptiveFocus,
  migrateState,
  scheduleReview,
  validateBackupPayload,
} from "./modules/learning-core.mjs";
import { apiFetch, getApiBaseUrl, setApiBaseUrl } from "./modules/api-client.mjs";
import {
  buildVoiceoverPrompt,
  buildSrt,
  composeVoiceoverText,
  estimateVoiceoverSeconds,
  formatVoiceoverForClipboard,
  formatYouTubePackage,
  normalizeVoiceoverResult,
  segmentVoiceoverCaptions,
} from "./modules/voiceover-core.mjs";

const prompts = [
  {
    question: "You meet a foreign coworker for the first time. Introduce yourself and ask one natural follow-up question.",
    chips: ["Small talk", "Follow-up", "Confidence"],
  },
  {
    question: "Listen-and-repeat drill: say this sentence naturally, then make your own version: I am still working on my English, but I am getting more comfortable.",
    chips: ["Shadowing", "Pronunciation", "Rhythm"],
  },
  {
    question: "A foreign friend says something too fast and you did not catch it. Respond naturally and keep the conversation going.",
    chips: ["Listening repair", "Clarifying", "Real life"],
  },
  {
    question: "Explain a Chinese festival to a foreign friend who knows nothing about it. Keep it simple and vivid.",
    chips: ["Culture", "Clarity", "Real life"],
  },
  {
    question: "Talk about your current job search or work goals in simple English. Focus on clear meaning, not perfect grammar.",
    chips: ["Work talk", "Clarity", "Real life"],
  },
];

const listeningDrills = [
  {
    sentence: "Could you say that again a little more slowly?",
    tip: "真实对话里最重要的救场句。注意 could you 连读，slowly 放慢并说清楚。",
    keywords: ["say", "again", "slowly"],
  },
  {
    sentence: "I am still working on my English, but I am getting more comfortable.",
    tip: "适合介绍自己的英语状态。重点练 working on 和 getting more comfortable 的节奏。",
    keywords: ["working", "english", "comfortable"],
  },
  {
    sentence: "What do you usually do after work?",
    tip: "自然寒暄句。usually 不要每个音都咬太重，after work 可以连起来。",
    keywords: ["usually", "after", "work"],
  },
  {
    sentence: "I did not catch the last part. What did you mean by that?",
    tip: "听不懂时不要沉默，用这句把对话接回来。",
    keywords: ["catch", "last", "mean"],
  },
  {
    sentence: "That sounds interesting. How did you get into it?",
    tip: "很自然的追问句。sounds interesting 后停一下，第二句语调上扬。",
    keywords: ["sounds", "interesting", "get"],
  },
  {
    sentence: "I am looking for a stable job where I can keep improving.",
    tip: "适合聊工作目标。stable job 和 keep improving 都是可复用表达。",
    keywords: ["stable", "job", "improving"],
  },
];

const dailyFlowTasks = [
  { id: "listen", title: "听一句", hint: "播放今日句子，先抓大意。", href: "#listening" },
  { id: "dictation", title: "默写检查", hint: "写下听到的内容，检查关键词。", href: "#listening" },
  { id: "shadow", title: "跟读模仿", hint: "分块听，然后模仿语速和重音。", href: "#listening" },
  { id: "speaking", title: "说一段", hint: "围绕今日题目表达清楚。", href: "#practice" },
  { id: "recording", title: "录音复盘", hint: "录 30-90 秒，回放并写自评。", href: "#practice" },
];

const planTemplates = {
  25: [
    ["5m", "Shadowing warm-up", "跟读 5 句短句，重点模仿重音、停顿和语调。"],
    ["10m", "Listening repair", "练习没听懂时的表达：Could you say that again? What do you mean by...?"],
    ["10m", "Speak & review", "围绕一个真实话题说 1 分钟，再记录 2 个可复用表达。"],
  ],
  45: [
    ["8m", "Listening input", "听一小段真实英语，先抓关键词，不追求每个词都懂。"],
    ["12m", "Shadowing", "跟读 6-8 句，模仿语速、连读和句子重音。"],
    ["15m", "Conversation drill", "围绕今日话题说 2 轮：第一轮敢说，第二轮说得更自然。"],
    ["10m", "Review", "复盘没听懂的词、卡顿点和下次要复用的句子。"],
  ],
  60: [
    ["10m", "Pronunciation", "练 5 个高频表达的重音、弱读和连读。"],
    ["15m", "Listening loop", "同一段材料听 3 遍：大意、关键词、完整复述。"],
    ["20m", "Speaking", "完成 2 个真实交流场景，并加入追问。"],
    ["15m", "Conversation repair", "练习没听懂时的追问、确认和转述。"],
  ],
  90: [
    ["15m", "Input", "精听一段材料，提炼 8 个能在真实对话里用的表达。"],
    ["25m", "Shadowing + retell", "先跟读，再用自己的话复述内容。"],
    ["25m", "Conversation", "模拟外教交流：追问、澄清、表达不同意见。"],
    ["15m", "Free talk", "围绕工作、生活、兴趣任选话题连续说。"],
    ["10m", "Review", "整理卡住的句子和下一次训练重点。"],
  ],
};

const stateKey = "englishCoachStateV9";
const legacyStateKeys = ["englishCoachStateV8", "englishCoachStateV7", "englishCoachStateV6"];
const audioDbName = "englishCoachAudioDB";
const audioStoreName = "recordings";
const defaultState = {
  stateVersion: CURRENT_STATE_VERSION,
  targetBand: "7.0",
  dailyMinutes: "45",
  sessionsDone: 0,
  streakDays: 0,
  lastDoneDate: "",
  promptIndex: 0,
  drillIndex: 0,
  listeningChecks: 0,
  listeningBestScore: 0,
  pronunciationChecks: 0,
  pronunciationBestScore: 0,
  lastPronunciationAttempt: null,
  pronunciationHistory: [],
  recordings: [],
  dailyFlowDate: "",
  dailyFlowDone: [],
  expressions: [],
  weeklyActivity: {},
  coachMode: "listeningSpeaking",
  conversationScenario: "daily conversation",
  correctionLevel: "gentle",
  responseLength: "short",
  voiceAccent: "en-US",
  coachSpeechRate: "0.95",
  showTranslation: true,
  autoSpeakCoach: true,
  continuousConversation: false,
  voiceoverDrafts: [],
  assessment: {
    completed: false,
    listening: 50,
    pronunciation: 50,
    response: 50,
    confidence: 50,
    assessedAt: "",
  },
  chatMessages: [
    {
      role: "coach",
      text: "Hi, I am your English coach. For now, we will focus on listening, shadowing, and real speaking. Send me one sentence, and I will help you respond more naturally.",
    },
  ],
};

let state = loadState();

const targetBand = document.querySelector("#targetBand");
const dailyMinutes = document.querySelector("#dailyMinutes");
const saveGoal = document.querySelector("#saveGoal");
const planList = document.querySelector("#planList");
const refreshPlan = document.querySelector("#refreshPlan");
const skillBars = document.querySelector("#skillBars");
const newPrompt = document.querySelector("#newPrompt");
const speakingPrompt = document.querySelector("#speakingPrompt");
const promptChips = document.querySelector("#promptChips");
const answerBox = document.querySelector("#answerBox");
const analyzeAnswer = document.querySelector("#analyzeAnswer");
const markDone = document.querySelector("#markDone");
const feedback = document.querySelector("#feedback");
const streakDays = document.querySelector("#streakDays");
const sessionsDone = document.querySelector("#sessionsDone");
const savedBand = document.querySelector("#savedBand");
const chatStream = document.querySelector("#chatStream");
const chatInput = document.querySelector("#chatInput");
const sendMessage = document.querySelector("#sendMessage");
const quickReplies = document.querySelectorAll(".quick-reply");
const drillSentence = document.querySelector("#drillSentence");
const drillTip = document.querySelector("#drillTip");
const speechRate = document.querySelector("#speechRate");
const newDrill = document.querySelector("#newDrill");
const playSentence = document.querySelector("#playSentence");
const playChunks = document.querySelector("#playChunks");
const dictationBox = document.querySelector("#dictationBox");
const checkDictation = document.querySelector("#checkDictation");
const dictationFeedback = document.querySelector("#dictationFeedback");
const speakAnswer = document.querySelector("#speakAnswer");
const speakToCoach = document.querySelector("#speakToCoach");
const startRecording = document.querySelector("#startRecording");
const stopRecording = document.querySelector("#stopRecording");
const saveRecording = document.querySelector("#saveRecording");
const recordingTimer = document.querySelector("#recordingTimer");
const recordingPlayback = document.querySelector("#recordingPlayback");
const recordingStatus = document.querySelector("#recordingStatus");
const recordingNote = document.querySelector("#recordingNote");
const recordingHistory = document.querySelector("#recordingHistory");
const dailyFlowPercent = document.querySelector("#dailyFlowPercent");
const dailyFlowStatus = document.querySelector("#dailyFlowStatus");
const dailyProgressBar = document.querySelector("#dailyProgressBar");
const dailyChecklist = document.querySelector("#dailyChecklist");
const resetDailyFlow = document.querySelector("#resetDailyFlow");
const saveDrillExpression = document.querySelector("#saveDrillExpression");
const expressionCount = document.querySelector("#expressionCount");
const reviewedTodayCount = document.querySelector("#reviewedTodayCount");
const expressionReviewHint = document.querySelector("#expressionReviewHint");
const expressionText = document.querySelector("#expressionText");
const expressionCategory = document.querySelector("#expressionCategory");
const expressionNote = document.querySelector("#expressionNote");
const addExpression = document.querySelector("#addExpression");
const expressionStatus = document.querySelector("#expressionStatus");
const expressionList = document.querySelector("#expressionList");
const sentenceMaterialCount = document.querySelector("#sentenceMaterialCount");
const wordMaterialCount = document.querySelector("#wordMaterialCount");
const audioMaterialCount = document.querySelector("#audioMaterialCount");
const materialSearch = document.querySelector("#materialSearch");
const materialFilters = document.querySelector("#materialFilters");
const materialType = document.querySelector("#materialType");
const libraryAudioPlayback = document.querySelector("#libraryAudioPlayback");
const weeklyDateRange = document.querySelector("#weeklyDateRange");
const weeklyTrainingDays = document.querySelector("#weeklyTrainingDays");
const weeklyListeningCount = document.querySelector("#weeklyListeningCount");
const weeklySpeakingCount = document.querySelector("#weeklySpeakingCount");
const weeklyExpressionCount = document.querySelector("#weeklyExpressionCount");
const weeklyChart = document.querySelector("#weeklyChart");
const weeklyCoachTitle = document.querySelector("#weeklyCoachTitle");
const weeklyCoachText = document.querySelector("#weeklyCoachText");
const weeklyScoreLine = document.querySelector("#weeklyScoreLine");
const copyWeeklyReport = document.querySelector("#copyWeeklyReport");
const weeklyReportStatus = document.querySelector("#weeklyReportStatus");
const aiServiceStatus = document.querySelector("#aiServiceStatus");
const conversationScenario = document.querySelector("#conversationScenario");
const correctionLevel = document.querySelector("#correctionLevel");
const responseLength = document.querySelector("#responseLength");
const voiceAccent = document.querySelector("#voiceAccent");
const coachSpeechRate = document.querySelector("#coachSpeechRate");
const showTranslation = document.querySelector("#showTranslation");
const autoSpeakCoach = document.querySelector("#autoSpeakCoach");
const continuousConversation = document.querySelector("#continuousConversation");
const mistakeMaterialCount = document.querySelector("#mistakeMaterialCount");
const exportLearningData = document.querySelector("#exportLearningData");
const dailySummary = document.querySelector("#dailySummary");
const clearConversation = document.querySelector("#clearConversation");
const pronunciationTarget = document.querySelector("#pronunciationTarget");
const pronunciationScore = document.querySelector("#pronunciationScore");
const playPronunciationTarget = document.querySelector("#playPronunciationTarget");
const startPronunciationTest = document.querySelector("#startPronunciationTest");
const pronunciationStatus = document.querySelector("#pronunciationStatus");
const pronunciationResult = document.querySelector("#pronunciationResult");
const pronunciationProgress = document.querySelector("#pronunciationProgress");
const pronunciationProviderStatus = document.querySelector("#pronunciationProviderStatus");
const installApp = document.querySelector("#installApp");
const assessmentForm = document.querySelector("#assessmentForm");
const assessmentStatus = document.querySelector("#assessmentStatus");
const adaptiveFocus = document.querySelector("#adaptiveFocus");
const assessmentControls = {
  listening: document.querySelector("#assessmentListening"),
  pronunciation: document.querySelector("#assessmentPronunciation"),
  response: document.querySelector("#assessmentResponse"),
  confidence: document.querySelector("#assessmentConfidence"),
};
const apiBaseUrl = document.querySelector("#apiBaseUrl");
const saveApiBaseUrlButton = document.querySelector("#saveApiBaseUrl");
const apiBaseStatus = document.querySelector("#apiBaseStatus");
const importLearningData = document.querySelector("#importLearningData");
const importLearningFile = document.querySelector("#importLearningFile");
const voiceoverForm = document.querySelector("#voiceoverForm");
const voiceoverSource = document.querySelector("#voiceoverSource");
const voiceoverSourceCount = document.querySelector("#voiceoverSourceCount");
const voiceoverStyle = document.querySelector("#voiceoverStyle");
const voiceoverFormat = document.querySelector("#voiceoverFormat");
const voiceoverDuration = document.querySelector("#voiceoverDuration");
const voiceoverAudience = document.querySelector("#voiceoverAudience");
const voiceoverStage = document.querySelector("#voiceoverStage");
const generateVoiceover = document.querySelector("#generateVoiceover");
const copyVoiceoverPrompt = document.querySelector("#copyVoiceoverPrompt");
const voiceoverStatus = document.querySelector("#voiceoverStatus");
const voiceoverServiceStatus = document.querySelector("#voiceoverServiceStatus");
const voiceoverTitle = document.querySelector("#voiceoverTitle");
const voiceoverHook = document.querySelector("#voiceoverHook");
const voiceoverScript = document.querySelector("#voiceoverScript");
const voiceoverWordCount = document.querySelector("#voiceoverWordCount");
const voiceoverEstimatedTime = document.querySelector("#voiceoverEstimatedTime");
const previewVoiceover = document.querySelector("#previewVoiceover");
const stopVoiceover = document.querySelector("#stopVoiceover");
const copyVoiceover = document.querySelector("#copyVoiceover");
const saveVoiceoverDraft = document.querySelector("#saveVoiceoverDraft");
const voiceoverKeywords = document.querySelector("#voiceoverKeywords");
const voiceoverCaptions = document.querySelector("#voiceoverCaptions");
const voiceoverDraftList = document.querySelector("#voiceoverDraftList");
const openTeleprompter = document.querySelector("#openTeleprompter");
const downloadVoiceoverSrt = document.querySelector("#downloadVoiceoverSrt");
const practiceVoiceoverPronunciation = document.querySelector("#practiceVoiceoverPronunciation");
const copyYouTubePackage = document.querySelector("#copyYouTubePackage");
const youtubeTitleOptions = document.querySelector("#youtubeTitleOptions");
const youtubeDescription = document.querySelector("#youtubeDescription");
const youtubeThumbnailText = document.querySelector("#youtubeThumbnailText");
const youtubeHashtags = document.querySelector("#youtubeHashtags");
const youtubeCallToAction = document.querySelector("#youtubeCallToAction");
const youtubePublishedUrl = document.querySelector("#youtubePublishedUrl");
const youtubeBrollList = document.querySelector("#youtubeBrollList");
const youtubeChapterList = document.querySelector("#youtubeChapterList");
const teleprompterDialog = document.querySelector("#teleprompterDialog");
const teleprompterTitle = document.querySelector("#teleprompterTitle");
const closeTeleprompter = document.querySelector("#closeTeleprompter");
const teleprompterFontSize = document.querySelector("#teleprompterFontSize");
const teleprompterSpeed = document.querySelector("#teleprompterSpeed");
const startTeleprompter = document.querySelector("#startTeleprompter");
const pauseTeleprompter = document.querySelector("#pauseTeleprompter");
const resetTeleprompter = document.querySelector("#resetTeleprompter");
const teleprompterContent = document.querySelector("#teleprompterContent");

let mediaRecorder;
let recordingStream;
let recordingChunks = [];
let recordingStartedAt = 0;
let recordingTimerId;
let currentRecordingBlob;
let currentRecordingDuration = 0;
let currentRecordingUrl;
let libraryRecordingUrl;
let activeMaterialFilter = "all";
let pronunciationRecognition;
let chatBusy = false;
let pronunciationProvider = "browser";
let azureAudioCapture;
let installPrompt;
let currentVoiceover;
let teleprompterAnimationFrame;
let teleprompterLastFrame = 0;

targetBand.value = state.targetBand;
dailyMinutes.value = state.dailyMinutes;
conversationScenario.value = state.conversationScenario;
correctionLevel.value = state.correctionLevel;
responseLength.value = state.responseLength;
voiceAccent.value = state.voiceAccent;
coachSpeechRate.value = state.coachSpeechRate;
showTranslation.checked = state.showTranslation;
autoSpeakCoach.checked = state.autoSpeakCoach;
continuousConversation.checked = state.continuousConversation;
Object.entries(assessmentControls).forEach(([key, control]) => {
  control.value = state.assessment[key];
  document.querySelector(`#assessment${key[0].toUpperCase()}${key.slice(1)}Value`).value = state.assessment[key];
});
apiBaseUrl.value = getApiBaseUrl();
ensureDailyFlowDate();

function loadState() {
  try {
    const current = localStorage.getItem(stateKey);
    if (current) return migrateState(JSON.parse(current), defaultState);
    for (const legacyKey of legacyStateKeys) {
      const legacy = localStorage.getItem(legacyKey);
      if (legacy) return migrateState(JSON.parse(legacy), defaultState);
    }
    return migrateState({}, defaultState);
  } catch {
    return migrateState({}, defaultState);
  }
}

function saveState() {
  state.stateVersion = CURRENT_STATE_VERSION;
  localStorage.setItem(stateKey, JSON.stringify(state));
}

function dateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function todayKey() {
  return dateKey();
}

function futureDateKey(days) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return dateKey(date);
}

function getLastSevenDays() {
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setDate(today.getDate() - (6 - index));
    return { date, key: dateKey(date) };
  });
}

function emptyActivity() {
  return {
    listeningPlays: 0,
    shadowing: 0,
    dictationChecks: 0,
    dictationBest: 0,
    speakingAnalyses: 0,
    recordings: 0,
    chatTurns: 0,
    expressionReviews: 0,
    completed: false,
  };
}

function recordTodayActivity(updates) {
  const key = todayKey();
  const current = { ...emptyActivity(), ...(state.weeklyActivity[key] || {}) };

  Object.entries(updates).forEach(([field, value]) => {
    if (field === "dictationBest") current[field] = Math.max(Number(current[field]) || 0, Number(value) || 0);
    else if (field === "completed") current[field] = Boolean(value) || current[field];
    else current[field] = (Number(current[field]) || 0) + Number(value || 0);
  });

  state.weeklyActivity[key] = current;
  const keepKeys = getLastSevenDays();
  const oldest = new Date(keepKeys[0].date);
  oldest.setDate(oldest.getDate() - 28);
  Object.keys(state.weeklyActivity).forEach((activityKey) => {
    if (activityKey < dateKey(oldest)) delete state.weeklyActivity[activityKey];
  });
  saveState();
  renderWeeklyReport();
  renderSkills();
  if (state.assessment.completed) renderPlan();
}

function ensureDailyFlowDate() {
  const today = todayKey();
  if (state.dailyFlowDate !== today) {
    state.dailyFlowDate = today;
    state.dailyFlowDone = [];
  }
}

function openAudioDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(audioDbName, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(audioStoreName);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function putRecordingBlob(id, blob) {
  const db = await openAudioDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(audioStoreName, "readwrite");
    transaction.objectStore(audioStoreName).put(blob, id);
    transaction.oncomplete = () => {
      db.close();
      resolve();
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

async function getRecordingBlob(id) {
  const db = await openAudioDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(audioStoreName, "readonly");
    const request = transaction.objectStore(audioStoreName).get(id);
    request.onsuccess = () => {
      db.close();
      resolve(request.result);
    };
    request.onerror = () => {
      db.close();
      reject(request.error);
    };
  });
}

async function getAllRecordingBlobs() {
  const db = await openAudioDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(audioStoreName, "readonly");
    const store = transaction.objectStore(audioStoreName);
    const keysRequest = store.getAllKeys();
    const valuesRequest = store.getAll();
    transaction.oncomplete = () => {
      db.close();
      resolve(keysRequest.result.map((id, index) => ({ id: String(id), blob: valuesRequest.result[index] })));
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

async function replaceRecordingBlobs(entries) {
  const db = await openAudioDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(audioStoreName, "readwrite");
    const store = transaction.objectStore(audioStoreName);
    store.clear();
    entries.forEach(({ id, blob }) => store.put(blob, id));
    transaction.oncomplete = () => {
      db.close();
      resolve();
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl) {
  const [header, encoded] = dataUrl.split(",", 2);
  const mime = header.startsWith("data:") && header.endsWith(";base64")
    ? header.slice(5, -7)
    : "";
  if (!mime.startsWith("audio/") || !encoded) throw new Error("录音数据格式不正确");
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}

function renderPlan() {
  const items = state.assessment.completed
    ? buildAdaptivePlan(state)
    : planTemplates[state.dailyMinutes] || planTemplates[45];
  planList.innerHTML = items
    .map(
      ([time, title, body]) => `
        <article class="plan-item">
          <div class="plan-time">${time}</div>
          <div>
            <h3>${title}</h3>
            <p>${body}</p>
          </div>
        </article>
      `,
    )
    .join("");
}

function renderDailyFlow() {
  ensureDailyFlowDate();
  const doneSet = new Set(state.dailyFlowDone);
  const doneCount = dailyFlowTasks.filter((task) => doneSet.has(task.id)).length;
  const percent = Math.round((doneCount / dailyFlowTasks.length) * 100);

  dailyFlowPercent.textContent = `${percent}%`;
  dailyFlowStatus.textContent = `完成 ${doneCount}/${dailyFlowTasks.length} 个步骤`;
  dailyProgressBar.style.width = `${percent}%`;
  dailyChecklist.innerHTML = dailyFlowTasks
    .map((task) => {
      const done = doneSet.has(task.id);
      return `
        <label class="daily-task ${done ? "done" : ""}">
          <input type="checkbox" data-flow-task="${escapeHtml(task.id)}" ${done ? "checked" : ""} />
          <span>
            <strong>${escapeHtml(task.title)}</strong>
            <p>${escapeHtml(task.hint)}</p>
          </span>
          <a href="${escapeHtml(task.href)}">去练习</a>
        </label>
      `;
    })
    .join("");
}

function renderSkills() {
  const scores = calculateSkillScores(state);
  const skills = [
    ["Listening accuracy", scores.listening],
    ["Pronunciation", scores.pronunciation],
    ["Response speed", scores.response],
    ["Speaking confidence", scores.confidence],
  ];
  skillBars.innerHTML = skills
    .map(([name, adjusted]) => {
      return `
        <div class="skill-row">
          <div class="skill-meta">
            <span>${name}</span>
            <span>${adjusted}%</span>
          </div>
          <div class="bar"><span style="width: ${adjusted}%"></span></div>
        </div>
      `;
    })
    .join("");
  renderAdaptiveFocus();
}

function renderPrompt() {
  const prompt = prompts[state.promptIndex % prompts.length];
  speakingPrompt.textContent = prompt.question;
  promptChips.innerHTML = prompt.chips.map((chip) => `<span>${chip}</span>`).join("");
}

function renderProgress() {
  streakDays.textContent = state.streakDays;
  sessionsDone.textContent = state.sessionsDone;
  savedBand.textContent = state.targetBand;
}

function renderRecordings() {
  const recordings = state.recordings.slice(0, 5);
  if (!recordings.length) {
    recordingHistory.innerHTML = `
      <article class="recording-item">
        <div>
          <strong>还没有保存录音</strong>
          <p>完成一次 30-90 秒录音后，保存到这里做复盘。</p>
        </div>
      </article>
    `;
    return;
  }

  recordingHistory.innerHTML = recordings
    .map(
      (item) => `
        <article class="recording-item">
          <div>
            <strong>${escapeHtml(item.dateLabel)} · ${formatDuration(item.durationMs)}</strong>
            <p>${escapeHtml(item.prompt)}</p>
            <p>${escapeHtml(item.note || "未填写自评。")}</p>
          </div>
          <button class="secondary play-saved-recording" type="button" data-recording-id="${escapeHtml(item.id)}">回放</button>
        </article>
      `,
    )
    .join("");
}

function renderAdaptiveFocus() {
  const { primary, secondary } = getAdaptiveFocus(state);
  assessmentStatus.textContent = state.assessment.completed ? "已建立基线" : "等待测评";
  assessmentStatus.dataset.ready = String(Boolean(state.assessment.completed));
  adaptiveFocus.innerHTML = `
    <article class="adaptive-focus-card">
      <span>今天第一重点 · ${primary.score} 分</span>
      <h3>${escapeHtml(primary.label)}</h3>
      <p>${escapeHtml(primary.action)}</p>
    </article>
    <article class="adaptive-focus-card secondary-focus">
      <span>迁移练习 · ${secondary.score} 分</span>
      <h3>${escapeHtml(secondary.label)}</h3>
      <p>${escapeHtml(secondary.action)}</p>
    </article>
  `;
}

function getVoiceoverSettings() {
  return {
    format: voiceoverFormat.value,
    style: voiceoverStyle.value,
    duration: Number(voiceoverDuration.value),
    audience: voiceoverAudience.value,
  };
}

function getEditedVoiceover() {
  const hashtagValues = youtubeHashtags.value.split(/\s+/).map((item) => item.trim()).filter(Boolean);
  const result = normalizeVoiceoverResult(
    {
      ...(currentVoiceover || {}),
      title: voiceoverTitle.value,
      hook: voiceoverHook.value,
      script: voiceoverScript.value,
      stage: voiceoverStage.value,
      publishedUrl: youtubePublishedUrl.value,
      youtube: {
        ...(currentVoiceover?.youtube || {}),
        description: youtubeDescription.value,
        thumbnailText: youtubeThumbnailText.value,
        hashtags: hashtagValues,
        callToAction: youtubeCallToAction.value,
      },
    },
    voiceoverSource.value,
    getVoiceoverSettings(),
  );
  if (currentVoiceover?.id) result.id = currentVoiceover.id;
  if (currentVoiceover?.createdAt) result.createdAt = currentVoiceover.createdAt;
  return result;
}

function renderYouTubePackage(result) {
  youtubeTitleOptions.innerHTML = result.youtube.titles.length
    ? result.youtube.titles
        .map((title) => `<button class="youtube-title-option" type="button" data-youtube-title="${escapeHtml(title)}">${escapeHtml(title)}</button>`)
        .join("")
    : '<p class="voiceover-empty">生成 YouTube 模式脚本后，这里会显示标题备选。</p>';
  youtubeDescription.value = result.youtube.description;
  youtubeThumbnailText.value = result.youtube.thumbnailText;
  youtubeHashtags.value = result.youtube.hashtags.join(" ");
  youtubeCallToAction.value = result.youtube.callToAction;
  youtubePublishedUrl.value = result.publishedUrl || "";
  youtubeBrollList.innerHTML = result.broll.length
    ? result.broll.map((item) => `<li><strong>${escapeHtml(item.cue || "画面")}</strong><br />${escapeHtml(item.visual)}</li>`).join("")
    : "<li>生成后会给出与口播段落对应的画面建议。</li>";
  youtubeChapterList.innerHTML = result.chapters.length
    ? result.chapters
        .map((item) => `<li><strong>${Math.floor(item.seconds / 60)}:${String(item.seconds % 60).padStart(2, "0")}</strong> ${escapeHtml(item.title)}</li>`)
        .join("")
    : "<li>长视频生成后会显示章节建议；Shorts 通常不需要章节。</li>";
}

function renderVoiceoverDerived(result = getEditedVoiceover()) {
  const spokenText = composeVoiceoverText(result);
  const wordCount = spokenText.split(/\s+/).filter(Boolean).length;
  const captions = segmentVoiceoverCaptions(spokenText);
  voiceoverWordCount.textContent = wordCount;
  voiceoverEstimatedTime.textContent = estimateVoiceoverSeconds(spokenText);
  voiceoverKeywords.innerHTML = result.keywords.length
    ? result.keywords
        .map((item) => `<span><strong>${escapeHtml(item.english)}</strong>${item.chinese ? ` · ${escapeHtml(item.chinese)}` : ""}</span>`)
        .join("")
    : "";
  voiceoverCaptions.innerHTML = captions.length
    ? captions.map((caption) => `<li>${escapeHtml(caption)}</li>`).join("")
    : "<li>输入或生成英文稿后，这里会自动拆分成适合口播字幕的短句。</li>";
  renderYouTubePackage(result);
}

function renderVoiceoverResult(result) {
  currentVoiceover = normalizeVoiceoverResult(result, result.source, result.settings);
  if (result.id) currentVoiceover.id = result.id;
  if (result.createdAt) currentVoiceover.createdAt = result.createdAt;
  voiceoverSource.value = currentVoiceover.source;
  voiceoverSourceCount.textContent = `${currentVoiceover.source.length}/2400`;
  voiceoverStyle.value = currentVoiceover.settings.style;
  voiceoverFormat.value = currentVoiceover.settings.format;
  voiceoverDuration.value = String(currentVoiceover.settings.duration);
  voiceoverAudience.value = currentVoiceover.settings.audience;
  voiceoverStage.value = currentVoiceover.stage;
  voiceoverTitle.value = currentVoiceover.title;
  voiceoverHook.value = currentVoiceover.hook;
  voiceoverScript.value = currentVoiceover.script;
  renderVoiceoverDerived(currentVoiceover);
}

function renderVoiceoverDrafts() {
  const drafts = state.voiceoverDrafts || [];
  if (!drafts.length) {
    voiceoverDraftList.innerHTML = '<p class="voiceover-empty">还没有保存草稿。生成或编辑英文稿后，可以保存到这里继续修改。</p>';
    return;
  }
  voiceoverDraftList.innerHTML = drafts
    .map((draft) => `
      <article class="voiceover-draft">
        <span class="voiceover-stage">${escapeHtml({ idea: "选题", draft: "草稿", ready: "待发布", published: "已发布" }[draft.stage] || "草稿")}</span>
        <strong>${escapeHtml(draft.title || draft.hook || "未命名口播")}</strong>
        <p>${escapeHtml(draft.source || draft.script)}</p>
        <p>${draft.durationSeconds || estimateVoiceoverSeconds(draft.script)} 秒 · ${new Date(draft.createdAt).toLocaleDateString("zh-CN")}</p>
        <div class="voiceover-draft-actions">
          <button class="secondary" type="button" data-load-voiceover="${escapeHtml(draft.id)}">继续编辑</button>
          <button class="secondary" type="button" data-delete-voiceover="${escapeHtml(draft.id)}">删除</button>
        </div>
      </article>
    `)
    .join("");
}

function downloadTextFile(filename, content, type = "text/plain;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function voiceoverFilename(extension) {
  const base = (voiceoverTitle.value || "youtube-voiceover")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "youtube-voiceover";
  return `${base}.${extension}`;
}

function stopTeleprompterScroll() {
  if (teleprompterAnimationFrame) cancelAnimationFrame(teleprompterAnimationFrame);
  teleprompterAnimationFrame = undefined;
  teleprompterLastFrame = 0;
}

function runTeleprompterFrame(timestamp) {
  if (!teleprompterLastFrame) teleprompterLastFrame = timestamp;
  const elapsed = Math.min(0.1, (timestamp - teleprompterLastFrame) / 1_000);
  teleprompterLastFrame = timestamp;
  teleprompterContent.scrollTop += Number(teleprompterSpeed.value) * elapsed;
  const finished = teleprompterContent.scrollTop + teleprompterContent.clientHeight >= teleprompterContent.scrollHeight - 2;
  if (finished) {
    stopTeleprompterScroll();
    return;
  }
  teleprompterAnimationFrame = requestAnimationFrame(runTeleprompterFrame);
}

function renderChat() {
  chatStream.innerHTML = state.chatMessages
    .map(
      (message) => `
        <article class="chat-message ${message.role}">
          <strong>${message.role === "coach" ? "Coach" : "You"}</strong>
          <p>${escapeHtml(message.text)}</p>
          ${message.translation && state.showTranslation ? `<p class="chat-translation">${escapeHtml(message.translation)}</p>` : ""}
          ${
            message.correction
              ? `<div class="chat-correction">
                  <span>更自然的说法</span>
                  <p>${escapeHtml(message.correction.improved)}</p>
                  <small>${escapeHtml(message.correction.explanation || "")}</small>
                </div>`
              : ""
          }
          ${
            message.usefulExpressions?.length
              ? `<div class="chat-expressions">${message.usefulExpressions
                  .map(
                    (item) => `<button type="button" data-save-chat-expression="${escapeHtml(item.text)}" data-expression-meaning="${escapeHtml(item.meaning || "")}">${escapeHtml(item.text)}</button>`,
                  )
                  .join("")}</div>`
              : ""
          }
        </article>
      `,
    )
    .join("");
  chatStream.scrollTop = chatStream.scrollHeight;
}

function renderListeningLab() {
  const drill = listeningDrills[state.drillIndex % listeningDrills.length];
  drillSentence.textContent = drill.sentence;
  drillTip.textContent = drill.tip;
  pronunciationTarget.textContent = drill.sentence;
  const saved = state.expressions.some(
    (item) => item.type === "sentence" && normalizeExpression(item.text) === normalizeExpression(drill.sentence),
  );
  saveDrillExpression.textContent = saved ? "已收藏" : "收藏句子";
  saveDrillExpression.disabled = saved;
}

function normalizeExpression(text) {
  return String(text || "").trim().toLowerCase().replace(/[.!?]+$/g, "").replace(/\s+/g, " ");
}

function makeExpressionId() {
  return window.crypto?.randomUUID?.() || `expression-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function setExpressionStatus(message, tone = "neutral") {
  expressionStatus.textContent = message;
  expressionStatus.dataset.tone = tone;
}

function getMaterialKeywords(text, provided = []) {
  if (provided.length) return [...new Set(provided.map((word) => word.toLowerCase()))].slice(0, 6);
  const stopWords = new Set([
    "about", "after", "again", "because", "could", "from", "have", "into", "more", "that", "their", "there", "these", "they", "this", "what", "when", "where", "which", "with", "would", "your",
  ]);
  return [...new Set(normalizeWords(text).filter((word) => word.length >= 4 && !stopWords.has(word)))].slice(0, 6);
}

function addExpressionItem(text, category, note = "", type = "sentence", keywords = []) {
  const cleanText = text.trim().replace(/\s+/g, " ");
  if (!cleanText) {
    setExpressionStatus(type === "word" ? "请先输入想收藏的英文单词。" : "请先输入一句想反复使用的英文表达。", "error");
    return false;
  }

  const duplicate = state.expressions.some(
    (item) => item.type === type && normalizeExpression(item.text) === normalizeExpression(cleanText),
  );
  if (duplicate) {
    setExpressionStatus("这份内容已经在素材库里了，可以直接搜索复习。", "error");
    return false;
  }

  state.expressions.unshift({
    id: makeExpressionId(),
    type,
    text: cleanText,
    category,
    note: note.trim(),
    keywords: type === "sentence" ? getMaterialKeywords(cleanText, keywords) : [],
    createdAt: Date.now(),
    reviewedDate: "",
    reviewCount: 0,
    mastery: 0,
    reviewEase: 2.5,
    reviewInterval: 0,
    nextReviewDate: todayKey(),
  });
  state.expressions = state.expressions.slice(0, 80);
  saveState();
  renderExpressions();
  renderListeningLab();
  setExpressionStatus("已加入素材库。现在朗读三遍，再尝试不看文字说出来。", "success");
  return true;
}

function renderExpressions() {
  const expressions = Array.isArray(state.expressions) ? state.expressions : [];
  const audioItems = state.recordings.map((recording) => ({
    ...recording,
    type: "audio",
    text: recording.prompt,
    createdAt: recording.createdAt || Number(String(recording.id).replace("rec-", "")) || 0,
  }));
  const allItems = [...expressions, ...audioItems].sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  const today = todayKey();
  const reviewedToday = expressions.filter((item) => item.reviewedDate === today).length;
  const sentenceCount = expressions.filter((item) => item.type === "sentence").length;
  const wordCount = expressions.filter((item) => item.type === "word").length;
  const mistakeCount = expressions.filter((item) => item.type === "mistake").length;
  const query = materialSearch.value.trim().toLowerCase();
  const visibleItems = allItems.filter((item) => {
    if (activeMaterialFilter !== "all" && item.type !== activeMaterialFilter) return false;
    const searchable = [item.text, item.improved, item.note, item.category, item.dateLabel, ...(item.keywords || [])].join(" ").toLowerCase();
    return !query || searchable.includes(query);
  });

  expressionCount.textContent = allItems.length;
  sentenceMaterialCount.textContent = sentenceCount;
  wordMaterialCount.textContent = wordCount;
  audioMaterialCount.textContent = audioItems.length;
  mistakeMaterialCount.textContent = mistakeCount;
  reviewedTodayCount.textContent = reviewedToday;
  expressionReviewHint.textContent = expressions.length
    ? reviewedToday >= Math.min(expressions.length, 5)
      ? "今天的复习目标已完成，试着在口语练习里主动用出其中一条。"
      : `今天再复习 ${Math.min(expressions.length, 5) - reviewedToday} 条，重点练到能脱口而出。`
    : "收藏真正会在交流里用到的句子和单词。";

  if (!visibleItems.length) {
    expressionList.innerHTML = `
      <article class="expression-empty">
        <strong>${allItems.length ? "没有找到匹配素材" : "素材库还是空的"}</strong>
        <p>${allItems.length ? "换一个关键词，或切换到“全部”继续查找。" : "从听力区收藏句子、保存录音，或者在这里添加单词。"}</p>
      </article>
    `;
    return;
  }

  expressionList.innerHTML = visibleItems
    .map((item) => {
      if (item.type === "audio") {
        return `
          <article class="expression-item material-audio">
            <div class="expression-copy">
              <div class="expression-meta">
                <span>音频</span>
                <small>${escapeHtml(item.dateLabel || "已保存录音")} · ${formatDuration(item.durationMs)}</small>
              </div>
              <strong>${escapeHtml(item.prompt || "口语录音")}</strong>
              <p>${escapeHtml(item.note || "未填写录音自评。")}</p>
            </div>
            <div class="expression-actions">
              <button class="secondary play-library-recording" type="button" data-recording-id="${escapeHtml(item.id)}">播放录音</button>
            </div>
          </article>
        `;
      }

      if (item.type === "mistake") {
        const due = !item.nextReviewDate || item.nextReviewDate <= today;
        return `
          <article class="expression-item material-mistake ${due ? "due" : ""}">
            <div class="expression-copy">
              <div class="expression-meta"><span>错句</span><small>${due ? "今天复习" : `下次 ${escapeHtml(item.nextReviewDate)}`}</small></div>
              <p class="mistake-original">${escapeHtml(item.text)}</p>
              <strong>${escapeHtml(item.improved)}</strong>
              ${item.note ? `<p>${escapeHtml(item.note)}</p>` : ""}
            </div>
            <div class="expression-actions">
              <button class="secondary speak-expression" type="button" data-material-id="${escapeHtml(item.id)}" data-speak-text="${escapeHtml(item.improved)}">朗读改句</button>
              <button class="secondary review-expression" type="button" data-material-id="${escapeHtml(item.id)}" data-review-quality="1">不熟</button>
              <button class="secondary review-expression" type="button" data-material-id="${escapeHtml(item.id)}" data-review-quality="3">记得</button>
              <button class="review-expression" type="button" data-material-id="${escapeHtml(item.id)}" data-review-quality="5">掌握</button>
              <button class="secondary delete-expression" type="button" data-material-id="${escapeHtml(item.id)}">删除</button>
            </div>
          </article>
        `;
      }

      const reviewed = item.reviewedDate === today;
      const typeLabel = item.type === "word" ? "单词" : "句子";
      const keywords = item.type === "sentence" ? getMaterialKeywords(item.text, item.keywords || []) : [];
      return `
        <article class="expression-item ${reviewed ? "reviewed" : ""}">
          <div class="expression-copy">
            <div class="expression-meta">
              <span>${typeLabel}</span>
              <span>${escapeHtml(item.category || "日常交流")}</span>
              <small>${item.nextReviewDate && item.nextReviewDate > today ? `下次 ${escapeHtml(item.nextReviewDate)}` : "今天复习"} · 累计 ${Number(item.reviewCount) || 0} 次</small>
            </div>
            <strong>${escapeHtml(item.text)}</strong>
            ${item.note ? `<p>${escapeHtml(item.note)}</p>` : ""}
            ${keywords.length ? `<div class="material-keywords">${keywords.map((word) => `<span>${escapeHtml(word)}</span>`).join("")}</div>` : ""}
          </div>
          <div class="expression-actions">
            <button class="secondary speak-expression" type="button" data-material-id="${escapeHtml(item.id)}">朗读</button>
            <button class="secondary review-expression" type="button" data-material-id="${escapeHtml(item.id)}" data-review-quality="1">不熟</button>
            <button class="secondary review-expression" type="button" data-material-id="${escapeHtml(item.id)}" data-review-quality="3">记得</button>
            <button class="review-expression" type="button" data-material-id="${escapeHtml(item.id)}" data-review-quality="5">掌握</button>
            <button class="secondary delete-expression" type="button" data-material-id="${escapeHtml(item.id)}">删除</button>
          </div>
        </article>
      `;
    })
    .join("");
}

function activityTotal(activity) {
  return (
    Number(activity.listeningPlays || 0) +
    Number(activity.shadowing || 0) +
    Number(activity.dictationChecks || 0) +
    Number(activity.speakingAnalyses || 0) +
    Number(activity.recordings || 0) +
    Number(activity.chatTurns || 0) +
    Number(activity.expressionReviews || 0) +
    (activity.completed ? 1 : 0)
  );
}

function getWeeklySummary() {
  const days = getLastSevenDays().map((day) => ({
    ...day,
    activity: { ...emptyActivity(), ...(state.weeklyActivity[day.key] || {}) },
  }));
  const trainingDays = days.filter((day) => activityTotal(day.activity) > 0).length;
  const listeningCount = days.reduce(
    (total, day) => total + day.activity.listeningPlays + day.activity.shadowing + day.activity.dictationChecks,
    0,
  );
  const speakingCount = days.reduce(
    (total, day) => total + day.activity.speakingAnalyses + day.activity.recordings + day.activity.chatTurns,
    0,
  );
  const expressionReviews = days.reduce((total, day) => total + day.activity.expressionReviews, 0);
  const recordings = days.reduce((total, day) => total + day.activity.recordings, 0);
  const completedDays = days.filter((day) => day.activity.completed).length;
  const dictationBest = Math.max(0, ...days.map((day) => Number(day.activity.dictationBest) || 0));

  return { days, trainingDays, listeningCount, speakingCount, expressionReviews, recordings, completedDays, dictationBest };
}

function getWeeklyCoachNote(summary) {
  if (!summary.trainingDays) {
    return {
      title: "本周从今天开始",
      text: "先完成一次“听一句 - 跟读 - 说一段”的短闭环。连续练 20 分钟，比一次练很久更容易形成口语反应。",
    };
  }

  const consistencyLead = summary.trainingDays < 3 ? `目前练了 ${summary.trainingDays} 天，先把目标放在每周至少 3 天。` : `本周已经练了 ${summary.trainingDays} 天，训练节奏正在稳定。`;
  const ratios = [
    ["listening", summary.listeningCount / 10],
    ["speaking", summary.speakingCount / 5],
    ["expressions", summary.expressionReviews / 5],
  ].sort((a, b) => a[1] - b[1]);

  if (ratios[0][0] === "listening") {
    return {
      title: "下一步：增加精听与跟读",
      text: `${consistencyLead} 下次优先把同一句听 3 遍，再分块跟读；不要急着换材料，先把声音和意思连起来。`,
    };
  }

  if (ratios[0][0] === "speaking") {
    return {
      title: "下一步：把输入变成输出",
      text: `${consistencyLead} 每次听完立即用自己的话说 30-60 秒，并保存一段录音；目标是清楚、连续，不是复杂。`,
    };
  }

  return {
    title: "下一步：主动复用表达",
    text: `${consistencyLead} 每天选 3-5 条表达，先朗读，再在口语回答里主动使用其中一句，让“看得懂”逐渐变成“说得出”。`,
  };
}

function renderWeeklyReport() {
  const summary = getWeeklySummary();
  const coachNote = getWeeklyCoachNote(summary);
  const firstDay = summary.days[0].date;
  const lastDay = summary.days[summary.days.length - 1].date;

  weeklyDateRange.textContent = `${firstDay.getMonth() + 1}/${firstDay.getDate()} - ${lastDay.getMonth() + 1}/${lastDay.getDate()}`;
  weeklyTrainingDays.textContent = summary.trainingDays;
  weeklyListeningCount.textContent = summary.listeningCount;
  weeklySpeakingCount.textContent = summary.speakingCount;
  weeklyExpressionCount.textContent = summary.expressionReviews;
  weeklyCoachTitle.textContent = coachNote.title;
  weeklyCoachText.textContent = coachNote.text;
  weeklyScoreLine.innerHTML = `
    <span>最佳默写 <strong>${summary.dictationBest || "--"}${summary.dictationBest ? "%" : ""}</strong></span>
    <span>录音 <strong>${summary.recordings}</strong></span>
    <span>完整闭环 <strong>${summary.completedDays}</strong></span>
  `;

  const weekday = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  weeklyChart.innerHTML = summary.days
    .map(({ date, activity }) => {
      const score = Math.min(
        100,
        activity.listeningPlays * 8 +
          activity.shadowing * 10 +
          activity.dictationChecks * 15 +
          activity.speakingAnalyses * 16 +
          activity.recordings * 18 +
          activity.chatTurns * 8 +
          activity.expressionReviews * 8 +
          (activity.completed ? 12 : 0),
      );
      const label = `${weekday[date.getDay()]} ${date.getMonth() + 1}/${date.getDate()}`;
      return `
        <div class="weekly-day">
          <span>${label}</span>
          <div class="weekly-track" aria-label="${label} 训练活跃度 ${score}%">
            <i style="width: ${score}%"></i>
          </div>
          <strong>${activityTotal(activity) ? activityTotal(activity) : "-"}</strong>
        </div>
      `;
    })
    .join("");
  renderDailySummary();
}

function renderDailySummary() {
  const activity = { ...emptyActivity(), ...(state.weeklyActivity[todayKey()] || {}) };
  const completedSteps = state.dailyFlowDate === todayKey() ? state.dailyFlowDone.length : 0;
  const dueMaterials = state.expressions.filter(
    (item) => item.type !== "audio" && (!item.nextReviewDate || item.nextReviewDate <= todayKey()),
  ).length;
  const speakingOutputs = activity.speakingAnalyses + activity.recordings + activity.chatTurns;
  dailySummary.innerHTML = `
    <div>
      <p class="drill-label">Today Summary</p>
      <h3>今日学习总结</h3>
    </div>
    <p>完成训练步骤 <strong>${completedSteps}/5</strong>，听力动作 <strong>${activity.listeningPlays + activity.shadowing + activity.dictationChecks}</strong> 次，口语输出 <strong>${speakingOutputs}</strong> 次，待复习素材 <strong>${dueMaterials}</strong> 条。</p>
  `;
}

async function checkAiService() {
  try {
    const response = await apiFetch("/api/config", {}, 8_000);
    if (!response.ok) throw new Error("Service unavailable");
    const config = await response.json();
    aiServiceStatus.textContent = config.deepSeekConfigured ? `${config.model} 在线` : "本地教练";
    aiServiceStatus.dataset.online = String(Boolean(config.deepSeekConfigured));
    voiceoverServiceStatus.textContent = config.deepSeekConfigured ? `${config.model} 可用` : "需要 AI 后端";
    voiceoverServiceStatus.dataset.online = String(Boolean(config.deepSeekConfigured));
    pronunciationProvider = config.azureSpeechConfigured ? "azure" : "browser";
    pronunciationProviderStatus.textContent = config.azureSpeechConfigured ? "Azure 音素评分" : "浏览器估分";
    pronunciationProviderStatus.dataset.online = String(Boolean(config.azureSpeechConfigured));
  } catch {
    aiServiceStatus.textContent = "本地教练";
    aiServiceStatus.dataset.online = "false";
    voiceoverServiceStatus.textContent = "需要 AI 后端";
    voiceoverServiceStatus.dataset.online = "false";
    pronunciationProvider = "browser";
    pronunciationProviderStatus.textContent = "浏览器估分";
    pronunciationProviderStatus.dataset.online = "false";
  }
}

function buildWeeklyReportText() {
  const summary = getWeeklySummary();
  const coachNote = getWeeklyCoachNote(summary);
  return [
    "English Coach 最近 7 天学习报告",
    `训练天数：${summary.trainingDays}/7`,
    `听力动作：${summary.listeningCount} 次`,
    `口语输出：${summary.speakingCount} 次`,
    `录音复盘：${summary.recordings} 次`,
    `表达复习：${summary.expressionReviews} 次`,
    `最佳默写：${summary.dictationBest ? `${summary.dictationBest}%` : "暂无"}`,
    `完整训练闭环：${summary.completedDays} 天`,
    `教练建议：${coachNote.title}。${coachNote.text}`,
  ].join("\n");
}

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function setRecordingStatus(message) {
  recordingStatus.textContent = message;
}

function updateRecordingTimer() {
  recordingTimer.textContent = formatDuration(Date.now() - recordingStartedAt);
}

function resetCurrentRecordingUrl() {
  if (currentRecordingUrl) URL.revokeObjectURL(currentRecordingUrl);
  currentRecordingUrl = "";
}

function setCurrentRecordingBlob(blob, durationMs) {
  currentRecordingBlob = blob;
  currentRecordingDuration = durationMs;
  resetCurrentRecordingUrl();
  currentRecordingUrl = URL.createObjectURL(blob);
  recordingPlayback.src = currentRecordingUrl;
  recordingPlayback.classList.add("has-audio");
  saveRecording.disabled = false;
}

function stopRecordingTracks() {
  recordingStream?.getTracks().forEach((track) => track.stop());
  recordingStream = undefined;
}

async function startAudioRecording() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    setRecordingStatus("当前浏览器不支持录音。建议用 Chrome 或 Edge，并通过本地服务 http://127.0.0.1 打开。");
    return;
  }

  try {
    recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recordingChunks = [];
    currentRecordingBlob = undefined;
    saveRecording.disabled = true;
    recordingPlayback.removeAttribute("src");
    recordingPlayback.classList.remove("has-audio");

    mediaRecorder = new MediaRecorder(recordingStream);
    recordingStartedAt = Date.now();
    recordingTimer.textContent = "00:00";
    recordingTimerId = window.setInterval(updateRecordingTimer, 250);

    mediaRecorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) recordingChunks.push(event.data);
    });

    mediaRecorder.addEventListener("stop", () => {
      window.clearInterval(recordingTimerId);
      const durationMs = Date.now() - recordingStartedAt;
      const blob = new Blob(recordingChunks, { type: mediaRecorder.mimeType || "audio/webm" });
      setCurrentRecordingBlob(blob, durationMs);
      stopRecordingTracks();
      startRecording.disabled = false;
      stopRecording.disabled = true;
      setRecordingStatus(`录音完成：${formatDuration(durationMs)}。先回放，再写一句自评，然后保存。`);
    });

    mediaRecorder.start();
    startRecording.disabled = true;
    stopRecording.disabled = false;
    setRecordingStatus("正在录音。放慢一点，说清楚比说复杂更重要。");
  } catch {
    stopRecordingTracks();
    startRecording.disabled = false;
    stopRecording.disabled = true;
    setRecordingStatus("没有拿到麦克风权限。请允许浏览器使用麦克风后再试。");
  }
}

function stopAudioRecording() {
  if (mediaRecorder?.state === "recording") {
    mediaRecorder.stop();
  }
}

async function saveCurrentRecording() {
  if (!currentRecordingBlob) {
    setRecordingStatus("还没有可保存的录音。先录一段，再保存。");
    return;
  }

  const id = `rec-${Date.now()}`;
  const prompt = speakingPrompt.textContent || "Free speaking practice";
  const note = recordingNote.value.trim() || answerBox.value.trim();
  const date = new Date();

  try {
    await putRecordingBlob(id, currentRecordingBlob);
    state.recordings.unshift({
      id,
      prompt,
      note,
      durationMs: currentRecordingDuration,
      createdAt: Date.now(),
      dateLabel: date.toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }),
    });
    state.recordings = state.recordings.slice(0, 12);
    saveState();
    renderRecordings();
    renderExpressions();
    recordTodayActivity({ recordings: 1 });
    completeFlowTask("recording");
    renderProgress();
    renderSkills();
    saveRecording.disabled = true;
    setRecordingStatus("已保存。本次录音会留在这个浏览器本地，可在下面记录里回放。");
  } catch {
    setRecordingStatus("保存录音失败。浏览器可能限制了本地存储空间。");
  }
}

async function playSavedRecording(id) {
  try {
    const blob = await getRecordingBlob(id);
    if (!blob) {
      setRecordingStatus("没有找到这条录音，可能浏览器本地数据被清理了。");
      return;
    }
    setCurrentRecordingBlob(blob, 0);
    saveRecording.disabled = true;
    await recordingPlayback.play();
    setRecordingStatus("正在回放已保存录音。听完后可以在自评框里补充新的观察。");
  } catch {
    setRecordingStatus("回放失败。请确认浏览器允许播放本地音频。");
  }
}

async function playLibraryRecording(id) {
  try {
    const blob = await getRecordingBlob(id);
    if (!blob) {
      setExpressionStatus("没有找到这条录音，可能浏览器本地数据已被清理。", "error");
      return;
    }
    if (libraryRecordingUrl) URL.revokeObjectURL(libraryRecordingUrl);
    libraryRecordingUrl = URL.createObjectURL(blob);
    libraryAudioPlayback.src = libraryRecordingUrl;
    libraryAudioPlayback.classList.add("has-audio");
    await libraryAudioPlayback.play();
    setExpressionStatus("正在素材库中播放录音。听完后可以对照句子或重点词继续复述。", "success");
  } catch {
    setExpressionStatus("录音播放失败，请确认浏览器允许播放本地音频。", "error");
  }
}

function analyzeText(text) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const sentences = text.split(/[.!?]+/).map((item) => item.trim()).filter(Boolean);
  const connectors = ["because", "however", "although", "for example", "therefore", "in addition", "as a result"];
  const connectorHits = connectors.filter((word) => text.toLowerCase().includes(word));
  const uniqueWords = new Set(words.map((word) => word.toLowerCase().replace(/[^a-z']/g, ""))).size;

  const feedbackItems = [];

  if (words.length < 45) {
    feedbackItems.push(["Fluency", "回答偏短。下一轮先按“背景 - 细节 - 感受 - 结果”扩展到至少 80 个词。"]);
  } else {
    feedbackItems.push(["Fluency", `长度不错，约 ${words.length} 个词。下一步练习减少停顿，并把例子说得更具体。`]);
  }

  if (connectorHits.length < 2) {
    feedbackItems.push(["Coherence", "连接词还可以更明显。试着加入 because, however, for example 这类逻辑标记。"]);
  } else {
    feedbackItems.push(["Coherence", `你已经使用了 ${connectorHits.slice(0, 3).join(", ")}，逻辑感更接近雅思高分回答。`]);
  }

  if (sentences.some((sentence) => sentence.split(/\s+/).length > 32)) {
    feedbackItems.push(["Grammar", "有句子过长的风险。口语里可以拆成短句，准确度和自然度都会更好。"]);
  } else {
    feedbackItems.push(["Grammar", "句子长度比较可控。下一步可以增加从句，但要保持主谓清楚。"]);
  }

  if (uniqueWords < 35) {
    feedbackItems.push(["Vocabulary", "词汇变化偏少。选 2 个普通词替换成更具体的表达，比如 good -> practical / memorable / efficient。"]);
  } else {
    feedbackItems.push(["Vocabulary", "词汇覆盖面不错。下一轮重点是搭配自然，比如 make progress, deal with pressure, keep in touch。"]);
  }

  return feedbackItems;
}

function renderFeedback(items) {
  feedback.innerHTML = items
    .map(
      ([title, body]) => `
        <article class="feedback-card">
          <h3>${escapeHtml(title)}</h3>
          <p>${escapeHtml(body)}</p>
        </article>
      `,
    )
    .join("");
}

function renderDictationFeedback(items) {
  dictationFeedback.innerHTML = items
    .map(
      ([title, body]) => `
        <article class="feedback-card">
          <h3>${escapeHtml(title)}</h3>
          <p>${escapeHtml(body)}</p>
        </article>
      `,
    )
    .join("");
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function markDailyDone() {
  const today = todayKey();
  if (state.lastDoneDate !== today) {
    state.sessionsDone += 1;
    state.streakDays += 1;
    state.lastDoneDate = today;
    saveState();
    recordTodayActivity({ completed: true });
  }
}

function completeFlowTask(taskId) {
  ensureDailyFlowDate();
  if (!dailyFlowTasks.some((task) => task.id === taskId)) return;

  if (!state.dailyFlowDone.includes(taskId)) {
    state.dailyFlowDone.push(taskId);
    saveState();
    renderDailyFlow();
  }

  if (state.dailyFlowDone.length >= dailyFlowTasks.length) {
    markDailyDone();
    renderProgress();
    renderSkills();
  }
}

function setFlowTask(taskId, done) {
  if (done) {
    completeFlowTask(taskId);
    return;
  }

  state.dailyFlowDone = state.dailyFlowDone.filter((id) => id !== taskId);
  saveState();
  renderDailyFlow();
}

function hasChinese(text) {
  return /[\u3400-\u9fff]/.test(text);
}

function normalizeWords(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function scoreDictation(expected, typed) {
  const expectedWords = normalizeWords(expected);
  const typedWords = normalizeWords(typed);
  const typedSet = new Set(typedWords);
  const matched = expectedWords.filter((word) => typedSet.has(word));
  const score = expectedWords.length ? Math.round((matched.length / expectedWords.length) * 100) : 0;
  const missing = expectedWords.filter((word) => !typedSet.has(word));

  return {
    score,
    matchedCount: matched.length,
    total: expectedWords.length,
    missing: [...new Set(missing)].slice(0, 8),
  };
}

function scorePronunciation(expected, heard) {
  const expectedWords = normalizeWords(expected);
  const heardWords = normalizeWords(heard);
  const rows = expectedWords.length + 1;
  const columns = heardWords.length + 1;
  const matrix = Array.from({ length: rows }, () => Array(columns).fill(0));

  for (let row = 0; row < rows; row += 1) matrix[row][0] = row;
  for (let column = 0; column < columns; column += 1) matrix[0][column] = column;

  for (let row = 1; row < rows; row += 1) {
    for (let column = 1; column < columns; column += 1) {
      const substitutionCost = expectedWords[row - 1] === heardWords[column - 1] ? 0 : 1;
      matrix[row][column] = Math.min(
        matrix[row - 1][column] + 1,
        matrix[row][column - 1] + 1,
        matrix[row - 1][column - 1] + substitutionCost,
      );
    }
  }

  const issues = [];
  let matched = 0;
  let missing = 0;
  let row = expectedWords.length;
  let column = heardWords.length;

  while (row > 0 || column > 0) {
    if (row > 0 && column > 0 && expectedWords[row - 1] === heardWords[column - 1]) {
      matched += 1;
      row -= 1;
      column -= 1;
      continue;
    }

    if (row > 0 && column > 0 && matrix[row][column] === matrix[row - 1][column - 1] + 1) {
      issues.unshift({ type: "substitution", expected: expectedWords[row - 1], heard: heardWords[column - 1] });
      row -= 1;
      column -= 1;
      continue;
    }

    if (row > 0 && matrix[row][column] === matrix[row - 1][column] + 1) {
      issues.unshift({ type: "missing", expected: expectedWords[row - 1], heard: "" });
      missing += 1;
      row -= 1;
      continue;
    }

    if (column > 0) {
      issues.unshift({ type: "extra", expected: "", heard: heardWords[column - 1] });
      column -= 1;
    }
  }

  const distance = matrix[expectedWords.length][heardWords.length];
  const longestLength = Math.max(expectedWords.length, heardWords.length, 1);
  const score = Math.max(0, Math.round((1 - distance / longestLength) * 100));
  const completeness = expectedWords.length
    ? Math.max(0, Math.round(((expectedWords.length - missing) / expectedWords.length) * 100))
    : 0;

  return { score, completeness, matched, expectedWords, heardWords, issues };
}

function resetPronunciationPanel() {
  pronunciationScore.textContent = "--";
  pronunciationResult.innerHTML = "";
  pronunciationStatus.textContent = "先听原句，再点击评分并完整复述。评分结果为浏览器语音识别估算。";
  renderPronunciationProgress();
}

function getPronunciationWeakWords() {
  const counts = new Map();
  state.pronunciationHistory.slice(-30).forEach((attempt) => {
    (attempt.issues || []).forEach((issue) => {
      if (!issue.expected || issue.type === "extra") return;
      const current = counts.get(issue.expected) || { word: issue.expected, count: 0, lastSeen: 0 };
      current.count += 1;
      current.lastSeen = Math.max(current.lastSeen, attempt.date || 0);
      counts.set(issue.expected, current);
    });
  });
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || b.lastSeen - a.lastSeen)
    .slice(0, 6);
}

function renderPronunciationProgress() {
  const history = state.pronunciationHistory.slice(-6);
  const sameSentence = state.pronunciationHistory.filter(
    (attempt) => attempt.target === pronunciationTarget.textContent,
  );
  const weakWords = getPronunciationWeakWords();
  const latest = sameSentence.at(-1);
  const previous = sameSentence.at(-2);
  const change = latest && previous ? latest.score - previous.score : null;
  const changeLabel = change === null
    ? "完成两次后显示进步幅度"
    : change > 0
      ? `同一句比上次提高 ${change} 分`
      : change < 0
        ? `同一句比上次低 ${Math.abs(change)} 分，慢速再练一次`
        : "同一句与上次持平";

  pronunciationProgress.innerHTML = `
    <div class="pronunciation-progress-head">
      <div>
        <p class="drill-label">Progress</p>
        <h4>最近发音进步</h4>
      </div>
      <span class="pronunciation-change" data-tone="${change !== null && change > 0 ? "positive" : "neutral"}">${changeLabel}</span>
    </div>
    ${history.length
      ? `<div class="pronunciation-chart" aria-label="最近 ${history.length} 次跟读成绩">
          ${history.map((attempt) => `
            <div class="pronunciation-bar" title="${new Date(attempt.date).toLocaleDateString("zh-CN")}：${attempt.score} 分">
              <strong>${attempt.score}</strong>
              <i style="height: ${Math.max(attempt.score, 8)}%"></i>
            </div>
          `).join("")}
        </div>`
      : '<p class="pronunciation-empty">完成第一次跟读评分后，这里会记录你的成绩趋势。</p>'}
    <div class="weak-word-review">
      <div>
        <strong>高频薄弱词</strong>
        <span>${weakWords.length ? weakWords.map((item) => `${item.word} · ${item.count}次`).join("  ") : "暂时没有累计错词"}</span>
      </div>
      <button id="practiceWeakWords" class="secondary" type="button" ${weakWords.length ? "" : "disabled"}>慢速复练</button>
    </div>
  `;
}

function practiseWeakWords() {
  const words = getPronunciationWeakWords().map((item) => item.word);
  if (!words.length) return;
  window.speechSynthesis?.cancel();
  let index = 0;
  const playNext = () => {
    if (index >= words.length) {
      pronunciationStatus.textContent = "错词慢速播放完成。现在重新复述整句，看看能否提高分数。";
      return;
    }
    const word = words[index];
    index += 1;
    pronunciationStatus.textContent = `正在练习：${word}（${index}/${words.length}）`;
    speak(word, { cancel: false, rate: 0.68, onend: playNext });
  };
  playNext();
}

function renderPronunciationResult(result, transcript) {
  const practiceIssues = result.issues.filter((issue) => issue.type !== "extra");
  const uniquePracticeWords = [...new Set(practiceIssues.map((issue) => issue.expected).filter(Boolean))];
  pronunciationScore.textContent = result.score;
  pronunciationStatus.textContent = result.score >= 85
    ? "整体识别很清楚。再模仿一次原句的重音和连读。"
    : "评分完成。先单独重练下面的词，再完整复述一次。";
  pronunciationResult.innerHTML = `
    <div class="pronunciation-metrics">
      <div><strong>${result.score}%</strong><span>单词准确度</span></div>
      <div><strong>${result.completeness}%</strong><span>句子完整度</span></div>
      <div><strong>${result.matched}/${result.expectedWords.length}</strong><span>准确识别</span></div>
    </div>
    <div class="recognized-speech">
      <span>浏览器识别为</span>
      <p>${escapeHtml(transcript || "没有识别到有效英语。")}</p>
    </div>
    <div class="pronunciation-issues">
      <h4>${uniquePracticeWords.length ? "需要重练的单词" : "本次没有发现明显漏读或错读"}</h4>
      ${
        uniquePracticeWords.length
          ? uniquePracticeWords
              .map((word) => practiceIssues.find((issue) => issue.expected === word))
              .map(
                (issue) => `
                  <button class="word-practice" type="button" data-practice-word="${escapeHtml(issue.expected)}">
                    <strong>${escapeHtml(issue.expected)}</strong>
                    <span>${issue.type === "missing" ? "未识别到" : `识别为 ${escapeHtml(issue.heard)}`}</span>
                  </button>
                `,
              )
              .join("")
          : '<p class="pronunciation-clear">继续练句子重音、节奏和自然连读。</p>'
      }
    </div>
  `;
}

function mergeFloat32Chunks(chunks) {
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const merged = new Float32Array(length);
  let offset = 0;
  chunks.forEach((chunk) => {
    merged.set(chunk, offset);
    offset += chunk.length;
  });
  return merged;
}

function downsampleAudio(samples, sourceRate, targetRate = 16000) {
  if (sourceRate === targetRate) return samples;
  const ratio = sourceRate / targetRate;
  const output = new Float32Array(Math.round(samples.length / ratio));
  for (let index = 0; index < output.length; index += 1) {
    const start = Math.round(index * ratio);
    const end = Math.min(Math.round((index + 1) * ratio), samples.length);
    let sum = 0;
    for (let sourceIndex = start; sourceIndex < end; sourceIndex += 1) sum += samples[sourceIndex];
    output[index] = sum / Math.max(end - start, 1);
  }
  return output;
}

function encodePcmWav(samples, sampleRate = 16000) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeText = (offset, text) => {
    for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index));
  };
  writeText(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  samples.forEach((sample) => {
    const limited = Math.max(-1, Math.min(1, sample));
    view.setInt16(offset, limited < 0 ? limited * 0x8000 : limited * 0x7fff, true);
    offset += 2;
  });
  return buffer;
}

function renderAzurePronunciationResult(data, result) {
  const weakWords = result.issues.map((issue) => issue.expected).filter(Boolean);
  pronunciationScore.textContent = data.score;
  pronunciationStatus.textContent = data.score >= 85
    ? "Azure 评分完成：发音整体清晰。继续模仿原句的重音、节奏和连读。"
    : "Azure 评分完成：先慢速复练下面的词，再完整跟读一次。";
  pronunciationResult.innerHTML = `
    <div class="pronunciation-metrics azure-metrics">
      <div><strong>${data.accuracyScore}%</strong><span>准确度</span></div>
      <div><strong>${data.fluencyScore}%</strong><span>流利度</span></div>
      <div><strong>${data.completenessScore}%</strong><span>完整度</span></div>
      <div><strong>${data.prosodyScore == null ? "--" : `${data.prosodyScore}%`}</strong><span>韵律语调</span></div>
    </div>
    <div class="recognized-speech">
      <span>Azure 识别结果</span>
      <p>${escapeHtml(data.transcript || "没有识别到有效英语。")}</p>
    </div>
    <div class="pronunciation-issues">
      <h4>${weakWords.length ? "需要重练的单词与音素" : "本次没有发现明显发音问题"}</h4>
      ${result.issues.length
        ? result.issues.map((issue) => `
            <button class="word-practice" type="button" data-practice-word="${escapeHtml(issue.expected)}">
              <strong>${escapeHtml(issue.expected)}</strong>
              <span>${issue.type === "missing" ? "漏读" : `准确度 ${issue.accuracyScore}%${issue.weakPhonemes ? ` · 音素 ${escapeHtml(issue.weakPhonemes)}` : ""}`}</span>
            </button>
          `).join("")
        : '<p class="pronunciation-clear">继续练句子重音、节奏和自然连读。</p>'}
    </div>
  `;
}

async function startAzurePronunciationAssessment() {
  if (!navigator.mediaDevices?.getUserMedia || !(window.AudioContext || window.webkitAudioContext)) {
    pronunciationProvider = "browser";
    pronunciationProviderStatus.textContent = "浏览器估分";
    startPronunciationAssessment();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const audioContext = new AudioContext();
    const source = audioContext.createMediaStreamSource(stream);
    const processor = audioContext.createScriptProcessor(4096, 1, 1);
    const silentGain = audioContext.createGain();
    const chunks = [];
    silentGain.gain.value = 0;
    processor.onaudioprocess = (event) => chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(audioContext.destination);
    azureAudioCapture = {
      stream,
      audioContext,
      source,
      processor,
      silentGain,
      chunks,
      startedAt: Date.now(),
      timer: window.setTimeout(() => stopAzurePronunciationAssessment(), 15000),
    };
    startPronunciationTest.textContent = "停止并评分";
    pronunciationStatus.textContent = "Azure 正在录音。完整复述上面的句子，说完后点击“停止并评分”。";
  } catch (error) {
    pronunciationStatus.textContent = error?.name === "NotAllowedError"
      ? "没有获得麦克风权限。请允许使用麦克风后重试。"
      : "无法启动录音，已切换为浏览器估分。";
    pronunciationProvider = "browser";
    pronunciationProviderStatus.textContent = "浏览器估分";
  }
}

async function stopAzurePronunciationAssessment() {
  if (!azureAudioCapture) return;
  const capture = azureAudioCapture;
  azureAudioCapture = null;
  window.clearTimeout(capture.timer);
  capture.processor.disconnect();
  capture.source.disconnect();
  capture.silentGain.disconnect();
  capture.stream.getTracks().forEach((track) => track.stop());
  await capture.audioContext.close();
  startPronunciationTest.disabled = true;
  startPronunciationTest.textContent = "Azure 评分中...";
  pronunciationStatus.textContent = "正在分析音素、流利度和语调，请稍等。";

  try {
    const duration = (Date.now() - capture.startedAt) / 1000;
    if (duration < 0.7) throw new Error("录音太短，请完整读完句子。");
    const samples = downsampleAudio(mergeFloat32Chunks(capture.chunks), capture.audioContext.sampleRate);
    const wav = encodePcmWav(samples);
    const query = new URLSearchParams({
      reference: pronunciationTarget.textContent,
      locale: state.voiceAccent === "en-GB" ? "en-GB" : "en-US",
    });
    const response = await apiFetch(`/api/pronunciation?${query}`, {
      method: "POST",
      headers: { "Content-Type": "audio/wav" },
      body: wav,
    }, 35_000);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Azure 评分失败");
    const issues = data.words
      .filter((word) => word.errorType !== "None" || word.accuracyScore < 70)
      .map((word) => ({
        type: word.errorType === "Omission" ? "missing" : "mispronunciation",
        expected: word.word,
        heard: "",
        accuracyScore: word.accuracyScore,
        weakPhonemes: word.phonemes.filter((item) => item.accuracyScore < 70).map((item) => item.phoneme).join(", "),
      }));
    const result = {
      provider: "azure",
      score: data.score,
      completeness: data.completenessScore,
      matched: Math.max(0, data.words.length - issues.length),
      expectedWords: data.words.map((word) => word.word),
      issues,
    };
    const attempt = {
      score: result.score,
      completeness: result.completeness,
      transcript: data.transcript,
      target: pronunciationTarget.textContent,
      provider: "azure",
      accuracyScore: data.accuracyScore,
      fluencyScore: data.fluencyScore,
      prosodyScore: data.prosodyScore,
      date: Date.now(),
      issues,
      matched: result.matched,
      total: result.expectedWords.length,
    };
    state.pronunciationChecks += 1;
    state.pronunciationBestScore = Math.max(state.pronunciationBestScore, result.score);
    state.lastPronunciationAttempt = attempt;
    state.pronunciationHistory.push(attempt);
    state.pronunciationHistory = state.pronunciationHistory.slice(-50);
    saveState();
    renderAzurePronunciationResult(data, result);
    renderPronunciationProgress();
    renderSkills();
    recordTodayActivity({ speakingAnalyses: 1 });
    completeFlowTask("shadow");
  } catch (error) {
    pronunciationProvider = "browser";
    pronunciationProviderStatus.textContent = "Azure 暂不可用，已切浏览器";
    pronunciationProviderStatus.dataset.online = "false";
    pronunciationStatus.textContent = `${error.message || "Azure 评分失败"} 你可以再次点击，使用浏览器估分。`;
  } finally {
    startPronunciationTest.disabled = false;
    startPronunciationTest.textContent = "重新跟读评分";
  }
}

function startPronunciationAssessment() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    pronunciationStatus.textContent = "当前浏览器不支持语音识别。建议使用最新版 Chrome 或 Edge。";
    return;
  }

  pronunciationRecognition?.abort?.();
  pronunciationRecognition = new SpeechRecognition();
  pronunciationRecognition.lang = "en-US";
  pronunciationRecognition.interimResults = false;
  pronunciationRecognition.continuous = false;
  pronunciationRecognition.maxAlternatives = 1;
  startPronunciationTest.disabled = true;
  startPronunciationTest.textContent = "正在听...";
  pronunciationStatus.textContent = "请完整复述上面的英文句子。说完后稍等一秒。";

  pronunciationRecognition.addEventListener("result", (event) => {
    const transcript = event.results[0][0].transcript;
    const result = scorePronunciation(pronunciationTarget.textContent, transcript);
    state.pronunciationChecks += 1;
    state.pronunciationBestScore = Math.max(state.pronunciationBestScore, result.score);
    state.lastPronunciationAttempt = {
      score: result.score,
      completeness: result.completeness,
      transcript,
      target: pronunciationTarget.textContent,
      date: Date.now(),
    };
    state.pronunciationHistory.push({
      ...state.lastPronunciationAttempt,
      issues: result.issues,
      matched: result.matched,
      total: result.expectedWords.length,
    });
    state.pronunciationHistory = state.pronunciationHistory.slice(-50);
    saveState();
    renderPronunciationResult(result, transcript);
    renderPronunciationProgress();
    renderSkills();
    recordTodayActivity({ speakingAnalyses: 1 });
    completeFlowTask("shadow");
  });

  pronunciationRecognition.addEventListener("error", (event) => {
    const messages = {
      "not-allowed": "没有获得麦克风权限。请允许使用麦克风后再试。",
      "no-speech": "没有听到清晰语音。请靠近麦克风并完整说一遍。",
      network: "语音识别服务暂时不可用，请稍后再试。",
    };
    pronunciationStatus.textContent = messages[event.error] || "本次识别失败，请重新复述。";
  });

  pronunciationRecognition.addEventListener("end", () => {
    startPronunciationTest.disabled = false;
    startPronunciationTest.textContent = "重新跟读评分";
  });

  pronunciationRecognition.start();
}

function speak(text, options = {}) {
  if (!("speechSynthesis" in window)) {
    renderDictationFeedback([["Not supported", "当前浏览器不支持朗读功能。可以手动朗读句子，继续做跟读练习。"]]);
    return;
  }

  if (options.cancel !== false) window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = options.lang || state.voiceAccent || "en-US";
  utterance.rate = Number(options.rate || speechRate.value || 0.9);
  utterance.pitch = 1;
  if (options.onend) utterance.addEventListener("end", options.onend);
  window.speechSynthesis.speak(utterance);
}

function startSpeechInput(target, afterResult) {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    const message = "当前浏览器不支持语音识别。你可以先手动输入，后续接 DeepSeek 和语音服务后再升级。";
    if (target === answerBox) renderFeedback([["Voice input", message]]);
    if (target === chatInput) sendChatMessage("I want to practise speaking, but voice input is not supported in this browser.");
    return;
  }

  const recognition = new SpeechRecognition();
  recognition.lang = "en-US";
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  recognition.onresult = (event) => {
    const transcript = event.results[0][0].transcript;
    target.value = target.value ? `${target.value.trim()} ${transcript}` : transcript;
    if (afterResult) afterResult(transcript);
  };
  recognition.onerror = () => {
    if (target === answerBox) renderFeedback([["Voice input", "语音识别没有成功。检查麦克风权限，或先用键盘输入。"]]);
  };
  recognition.start();
}

function buildLocalCoachResponse(text) {
  const lower = text.toLowerCase();
  const words = text.trim().split(/\s+/).filter(Boolean);
  const hasQuestion = text.includes("?") || lower.startsWith("what") || lower.startsWith("how") || lower.startsWith("why");
  const scenarioReplies = {
    "job interview": "That makes sense. What kind of role are you hoping to find, and what matters most to you about it?",
    "foreign coworker": "I can relate to that. What would you usually talk about with a new coworker on the first day?",
    restaurant: "Sounds good. Is there anything you usually ask about before ordering?",
    travel: "That would be useful on a trip. Which situation makes you feel least confident when travelling?",
    "phone call": "Phone calls can be tricky without facial cues. What would you say if the line was unclear?",
    "Chinese culture": "That is interesting. What is one detail a foreign friend might find surprising?",
  };
  let reply = scenarioReplies[state.conversationScenario];
  if (!reply) {
    if (hasChinese(text)) reply = "I get what you mean. Try saying the same idea in simple English, even if it is only two short sentences. What is the main point you want to express?";
    else if (hasQuestion) reply = "That is a thoughtful question. I think small daily conversations build confidence faster than waiting until your English feels perfect. What has helped you speak more comfortably so far?";
    else if (words.length < 8) reply = "Tell me a little more about that. What happened, and how did you feel about it?";
    else reply = "I see what you mean. That sounds like something you have thought about carefully. What would you like to change first?";
  }

  const improved = polishSentence(text);
  const shouldCorrect = state.correctionLevel === "strict" || (state.correctionLevel === "gentle" && improved !== text.trim());
  return {
    reply,
    translation: "本地教练正在继续这个话题。配置 DeepSeek 后会生成更贴合上下文的中文释义。",
    correction: shouldCorrect ? { original: text, improved, explanation: "先保持句子简洁，并确保大小写和常用缩写准确。" } : null,
    usefulExpressions: [],
  };
}

async function requestCoachResponse() {
  const messages = state.chatMessages
    .filter((message) => !message.pending)
    .slice(-16)
    .map((message) => ({ role: message.role === "coach" ? "assistant" : "user", content: message.text }));
  const response = await apiFetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages,
      settings: {
        scenario: state.conversationScenario,
        correctionLevel: state.correctionLevel,
        responseLength: state.responseLength,
      },
    }),
  }, 35_000);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "AI coach is unavailable");
  return data;
}

function saveCorrectionAsMistake(correction) {
  if (!correction?.improved || !correction?.original) return;
  const duplicate = state.expressions.some(
    (item) => item.type === "mistake" && normalizeExpression(item.text) === normalizeExpression(correction.original),
  );
  if (duplicate) return;
  state.expressions.unshift({
    id: makeExpressionId(),
    type: "mistake",
    text: correction.original,
    improved: correction.improved,
    note: correction.explanation || "",
    category: state.conversationScenario,
    createdAt: Date.now(),
    reviewedDate: "",
    reviewCount: 0,
    mastery: 0,
    reviewEase: 2.5,
    reviewInterval: 0,
    nextReviewDate: todayKey(),
    keywords: [],
  });
  state.expressions = state.expressions.slice(0, 100);
}

function polishSentence(text) {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return trimmed
    .replace(/\bi\b/g, "I")
    .replace(/\bim\b/gi, "I am")
    .replace(/\bdont\b/gi, "do not")
    .replace(/\bcant\b/gi, "cannot")
    .replace(/\bwanna\b/gi, "want to")
    .replace(/\bgonna\b/gi, "going to")
    .replace(/\bwant\s+(find|learn|improve|speak|go|try|work)\b/gi, "want to $1")
    .replace(/\bI am agree\b/gi, "I agree")
    .replace(/\bdiscuss about\b/gi, "discuss")
    .replace(/\bmore easier\b/gi, "easier")
    .replace(/\s+/g, " ")
    .replace(/^./, (char) => char.toUpperCase());
}

async function sendChatMessage(messageText = chatInput.value) {
  const text = messageText.trim();
  if (!text || chatBusy) return;

  state.chatMessages.push({ role: "user", text });
  chatInput.value = "";
  saveState();
  renderChat();
  recordTodayActivity({ chatTurns: 1 });
  chatBusy = true;
  sendMessage.disabled = true;
  sendMessage.textContent = "思考中...";

  let coachResponse;
  try {
    coachResponse = await requestCoachResponse();
    aiServiceStatus.textContent = "DeepSeek 在线";
    aiServiceStatus.dataset.online = "true";
  } catch {
    coachResponse = buildLocalCoachResponse(text);
    aiServiceStatus.textContent = "本地教练";
    aiServiceStatus.dataset.online = "false";
  }

  saveCorrectionAsMistake(coachResponse.correction);
  state.chatMessages.push({
    role: "coach",
    text: coachResponse.reply,
    translation: coachResponse.translation || "",
    correction: coachResponse.correction || null,
    usefulExpressions: coachResponse.usefulExpressions || [],
  });
  state.chatMessages = state.chatMessages.slice(-30);
  saveState();
  renderChat();
  renderExpressions();
  chatBusy = false;
  sendMessage.disabled = false;
  sendMessage.textContent = "发送";

  const continueListening = () => {
    if (state.continuousConversation) startSpeechInput(chatInput, () => sendChatMessage());
  };
  if (state.autoSpeakCoach) {
    speak(coachResponse.reply, { rate: state.coachSpeechRate, lang: state.voiceAccent, onend: continueListening });
  } else {
    continueListening();
  }
}

Object.entries(assessmentControls).forEach(([key, control]) => {
  const output = document.querySelector(`#assessment${key[0].toUpperCase()}${key.slice(1)}Value`);
  control.addEventListener("input", () => {
    output.value = control.value;
  });
});

assessmentForm.addEventListener("submit", (event) => {
  event.preventDefault();
  state.assessment = {
    completed: true,
    listening: Number(assessmentControls.listening.value),
    pronunciation: Number(assessmentControls.pronunciation.value),
    response: Number(assessmentControls.response.value),
    confidence: Number(assessmentControls.confidence.value),
    assessedAt: new Date().toISOString(),
  };
  saveState();
  renderPlan();
  renderSkills();
  renderFeedback([["Baseline saved", "能力基线已保存。之后的听写、跟读和开口记录会逐渐提高实际表现的权重。"]]);
});

saveApiBaseUrlButton.addEventListener("click", async () => {
  saveApiBaseUrlButton.disabled = true;
  apiBaseStatus.textContent = "正在检查服务…";
  apiBaseStatus.dataset.tone = "neutral";
  try {
    const normalized = setApiBaseUrl(apiBaseUrl.value);
    apiBaseUrl.value = normalized;
    if (!normalized) {
      apiBaseStatus.textContent = "已切换为同源或本地教练模式。";
      apiBaseStatus.dataset.tone = "success";
    } else {
      const response = await apiFetch("/api/health", {}, 8_000);
      if (!response.ok) throw new Error(`服务返回 ${response.status}`);
      apiBaseStatus.textContent = "连接成功，线上 AI 能力已启用。";
      apiBaseStatus.dataset.tone = "success";
    }
    await checkAiService();
  } catch (error) {
    apiBaseStatus.textContent = `连接失败：${error.message || "请检查地址和后端跨域设置"}`;
    apiBaseStatus.dataset.tone = "error";
    await checkAiService();
  } finally {
    saveApiBaseUrlButton.disabled = false;
  }
});

voiceoverSource.addEventListener("input", () => {
  voiceoverSourceCount.textContent = `${voiceoverSource.value.length}/2400`;
});

[voiceoverTitle, voiceoverHook, voiceoverScript].forEach((control) => {
  control.addEventListener("input", () => {
    currentVoiceover = getEditedVoiceover();
    renderVoiceoverDerived(currentVoiceover);
  });
});

[youtubeDescription, youtubeThumbnailText, youtubeHashtags, youtubeCallToAction, youtubePublishedUrl, voiceoverStage].forEach((control) => {
  control.addEventListener("input", () => {
    currentVoiceover = getEditedVoiceover();
  });
});

voiceoverFormat.addEventListener("change", () => {
  const duration = Number(voiceoverDuration.value);
  if (voiceoverFormat.value === "youtube_video" && duration < 180) voiceoverDuration.value = "180";
  if (voiceoverFormat.value === "youtube_short" && duration > 90) voiceoverDuration.value = "60";
});

voiceoverForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const source = voiceoverSource.value.trim();
  if (source.length < 10) {
    voiceoverStatus.textContent = "请先输入至少一句完整的中文原稿。";
    voiceoverStatus.dataset.tone = "error";
    return;
  }

  generateVoiceover.disabled = true;
  generateVoiceover.textContent = "正在改写…";
  voiceoverStatus.textContent = "正在保留原意并调整成自然口播节奏…";
  voiceoverStatus.dataset.tone = "neutral";
  try {
    const settings = getVoiceoverSettings();
    const response = await apiFetch("/api/voiceover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source, settings }),
    }, 60_000);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "英译口播服务暂不可用");
    const result = normalizeVoiceoverResult(data, source, settings);
    renderVoiceoverResult(result);
    voiceoverStatus.textContent = result.notes
      ? `口播稿已生成。翻译提醒：${result.notes}`
      : "口播稿已生成，可以直接修改、朗读预览或保存草稿。";
    voiceoverStatus.dataset.tone = "success";
  } catch (error) {
    voiceoverStatus.textContent = `${error.message || "生成失败"}。可以使用“复制备用提示词”，或先配置线上 AI 后端。`;
    voiceoverStatus.dataset.tone = "error";
  } finally {
    generateVoiceover.disabled = false;
    generateVoiceover.textContent = "生成英文口播";
  }
});

copyVoiceoverPrompt.addEventListener("click", async () => {
  const source = voiceoverSource.value.trim();
  if (!source) {
    voiceoverStatus.textContent = "请先输入中文原稿，再复制提示词。";
    voiceoverStatus.dataset.tone = "error";
    return;
  }
  try {
    await navigator.clipboard.writeText(buildVoiceoverPrompt(source, getVoiceoverSettings()));
    voiceoverStatus.textContent = "备用提示词已复制，可粘贴到任意支持中文的 AI 中生成英文口播稿。";
    voiceoverStatus.dataset.tone = "success";
  } catch {
    voiceoverStatus.textContent = "复制失败，请确认浏览器允许访问剪贴板。";
    voiceoverStatus.dataset.tone = "error";
  }
});

previewVoiceover.addEventListener("click", () => {
  const script = composeVoiceoverText(getEditedVoiceover());
  if (!script) {
    voiceoverStatus.textContent = "请先生成或输入英文口播稿。";
    voiceoverStatus.dataset.tone = "error";
    return;
  }
  speak(script, { lang: state.voiceAccent, rate: 0.92 });
  voiceoverStatus.textContent = "正在用浏览器英语语音朗读。可以边听边修改停顿和句长。";
  voiceoverStatus.dataset.tone = "success";
});

stopVoiceover.addEventListener("click", () => {
  window.speechSynthesis?.cancel();
  voiceoverStatus.textContent = "朗读已停止。";
  voiceoverStatus.dataset.tone = "neutral";
});

copyVoiceover.addEventListener("click", async () => {
  const result = getEditedVoiceover();
  if (!result.script) {
    voiceoverStatus.textContent = "还没有可以复制的英文口播稿。";
    voiceoverStatus.dataset.tone = "error";
    return;
  }
  try {
    await navigator.clipboard.writeText(formatVoiceoverForClipboard(result));
    voiceoverStatus.textContent = "英文标题、开场、口播稿和重点表达已复制。";
    voiceoverStatus.dataset.tone = "success";
  } catch {
    voiceoverStatus.textContent = "复制失败，请确认浏览器允许访问剪贴板。";
    voiceoverStatus.dataset.tone = "error";
  }
});

youtubeTitleOptions.addEventListener("click", (event) => {
  const button = event.target.closest("[data-youtube-title]");
  if (!button) return;
  voiceoverTitle.value = button.dataset.youtubeTitle;
  currentVoiceover = getEditedVoiceover();
  voiceoverStatus.textContent = "已选用这个 YouTube 标题，你仍可以继续修改。";
  voiceoverStatus.dataset.tone = "success";
});

copyYouTubePackage.addEventListener("click", async () => {
  const result = getEditedVoiceover();
  const content = formatYouTubePackage(result);
  if (!content) {
    voiceoverStatus.textContent = "还没有可复制的 YouTube 发布素材。";
    voiceoverStatus.dataset.tone = "error";
    return;
  }
  try {
    await navigator.clipboard.writeText(content);
    voiceoverStatus.textContent = "标题、简介、缩略图文案、标签、章节和结尾互动已复制。";
    voiceoverStatus.dataset.tone = "success";
  } catch {
    voiceoverStatus.textContent = "复制失败，请确认浏览器允许访问剪贴板。";
    voiceoverStatus.dataset.tone = "error";
  }
});

downloadVoiceoverSrt.addEventListener("click", () => {
  const content = buildSrt(getEditedVoiceover());
  if (!content) {
    voiceoverStatus.textContent = "请先生成或输入英文口播稿，再导出字幕。";
    voiceoverStatus.dataset.tone = "error";
    return;
  }
  downloadTextFile(voiceoverFilename("srt"), `\uFEFF${content}`, "application/x-subrip;charset=utf-8");
  voiceoverStatus.textContent = "SRT 字幕已下载。时间轴按当前口播语速估算，剪辑后可再微调。";
  voiceoverStatus.dataset.tone = "success";
});

openTeleprompter.addEventListener("click", () => {
  const result = getEditedVoiceover();
  const script = composeVoiceoverText(result);
  if (!script) {
    voiceoverStatus.textContent = "请先生成或输入英文口播稿。";
    voiceoverStatus.dataset.tone = "error";
    return;
  }
  stopTeleprompterScroll();
  teleprompterTitle.textContent = result.title || "English Voiceover";
  teleprompterContent.textContent = script;
  teleprompterContent.style.fontSize = `${teleprompterFontSize.value}px`;
  teleprompterContent.scrollTop = 0;
  teleprompterDialog.showModal();
});

startTeleprompter.addEventListener("click", () => {
  if (teleprompterAnimationFrame) return;
  teleprompterAnimationFrame = requestAnimationFrame(runTeleprompterFrame);
});

pauseTeleprompter.addEventListener("click", stopTeleprompterScroll);

resetTeleprompter.addEventListener("click", () => {
  stopTeleprompterScroll();
  teleprompterContent.scrollTop = 0;
});

teleprompterFontSize.addEventListener("input", () => {
  teleprompterContent.style.fontSize = `${teleprompterFontSize.value}px`;
});

closeTeleprompter.addEventListener("click", () => teleprompterDialog.close());
teleprompterDialog.addEventListener("close", stopTeleprompterScroll);

practiceVoiceoverPronunciation.addEventListener("click", () => {
  const selected = voiceoverScript.value.slice(voiceoverScript.selectionStart, voiceoverScript.selectionEnd).trim();
  const fullScript = composeVoiceoverText(getEditedVoiceover());
  const firstSentence = fullScript.match(/[^.!?]+[.!?]?/)?.[0]?.trim() || fullScript;
  const target = (selected || firstSentence).slice(0, 500);
  if (!target) {
    voiceoverStatus.textContent = "请先生成或输入英文口播稿。";
    voiceoverStatus.dataset.tone = "error";
    return;
  }
  pronunciationTarget.textContent = target;
  pronunciationScore.textContent = "--";
  pronunciationResult.innerHTML = "";
  pronunciationStatus.textContent = "已载入口播句子。先听原句，再点击“开始跟读评分”。";
  document.querySelector("#practice").scrollIntoView({ behavior: "smooth", block: "start" });
  voiceoverStatus.textContent = "已把选中句子送到发音复练；未选中文本时默认使用第一句。";
  voiceoverStatus.dataset.tone = "success";
});

saveVoiceoverDraft.addEventListener("click", () => {
  const result = getEditedVoiceover();
  if (!result.script) {
    voiceoverStatus.textContent = "请先生成或输入英文口播稿，再保存草稿。";
    voiceoverStatus.dataset.tone = "error";
    return;
  }
  const draft = {
    ...result,
    id: currentVoiceover?.id || `voiceover-${Date.now()}`,
    createdAt: Date.now(),
  };
  state.voiceoverDrafts = [draft, ...(state.voiceoverDrafts || []).filter((item) => item.id !== draft.id)].slice(0, 12);
  currentVoiceover = draft;
  saveState();
  renderVoiceoverDrafts();
  voiceoverStatus.textContent = "草稿已保存在当前浏览器，并会包含在完整备份中。";
  voiceoverStatus.dataset.tone = "success";
});

voiceoverDraftList.addEventListener("click", (event) => {
  const loadButton = event.target.closest("[data-load-voiceover]");
  const deleteButton = event.target.closest("[data-delete-voiceover]");
  if (loadButton) {
    const draft = state.voiceoverDrafts.find((item) => item.id === loadButton.dataset.loadVoiceover);
    if (!draft) return;
    renderVoiceoverResult(draft);
    voiceoverStatus.textContent = "草稿已载入，可以继续修改、朗读或重新生成。";
    voiceoverStatus.dataset.tone = "success";
    document.querySelector("#voiceover").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (deleteButton) {
    state.voiceoverDrafts = state.voiceoverDrafts.filter((item) => item.id !== deleteButton.dataset.deleteVoiceover);
    if (currentVoiceover?.id === deleteButton.dataset.deleteVoiceover) currentVoiceover = undefined;
    saveState();
    renderVoiceoverDrafts();
    voiceoverStatus.textContent = "草稿已删除。";
    voiceoverStatus.dataset.tone = "neutral";
  }
});

newDrill.addEventListener("click", () => {
  state.drillIndex = (state.drillIndex + 1) % listeningDrills.length;
  dictationBox.value = "";
  dictationFeedback.innerHTML = "";
  saveState();
  renderListeningLab();
  resetPronunciationPanel();
});

saveDrillExpression.addEventListener("click", () => {
  const drill = listeningDrills[state.drillIndex % listeningDrills.length];
  addExpressionItem(drill.sentence, "没听懂时", drill.tip, "sentence", drill.keywords);
});

playSentence.addEventListener("click", () => {
  const drill = listeningDrills[state.drillIndex % listeningDrills.length];
  speak(drill.sentence);
  recordTodayActivity({ listeningPlays: 1 });
  completeFlowTask("listen");
});

playChunks.addEventListener("click", () => {
  const drill = listeningDrills[state.drillIndex % listeningDrills.length];
  const chunks = drill.sentence.split(/(?<=,)|(?<=\.)|\s(?=but|where|what|how)/i).map((item) => item.trim()).filter(Boolean);
  window.speechSynthesis?.cancel();
  let delay = 0;
  chunks.forEach((chunk) => {
    window.setTimeout(() => speak(chunk, { cancel: false, rate: Math.max(Number(speechRate.value) - 0.1, 0.65) }), delay);
    delay += 1900;
  });
  recordTodayActivity({ shadowing: 1 });
  completeFlowTask("shadow");
});

checkDictation.addEventListener("click", () => {
  const drill = listeningDrills[state.drillIndex % listeningDrills.length];
  const typed = dictationBox.value.trim();
  if (!typed) {
    renderDictationFeedback([["Try first", "先听一遍并默写你听到的内容，再检查。"]]);
    return;
  }

  const result = scoreDictation(drill.sentence, typed);
  state.listeningChecks += 1;
  state.listeningBestScore = Math.max(state.listeningBestScore, result.score);
  saveState();
  recordTodayActivity({ dictationChecks: 1, dictationBest: result.score });

  const keywordHits = drill.keywords.filter((word) => normalizeWords(typed).includes(word));
  const missingText = result.missing.length ? `容易漏掉：${result.missing.join(", ")}。` : "这句核心词基本都抓到了。";
  renderDictationFeedback([
    ["Listening score", `匹配度 ${result.score}%（${result.matchedCount}/${result.total}）。${missingText}`],
    ["Keywords", `关键词命中 ${keywordHits.length}/${drill.keywords.length}：${keywordHits.join(", ") || "还没有命中关键词"}。`],
    ["Shadowing", `现在看着原句跟读 3 遍：慢速一遍，自然语速一遍，不看文本一遍。`],
  ]);
  renderSkills();
  completeFlowTask("dictation");
});

speakAnswer.addEventListener("click", () => {
  startSpeechInput(answerBox);
});

playPronunciationTarget.addEventListener("click", () => {
  speak(pronunciationTarget.textContent);
});

startPronunciationTest.addEventListener("click", async () => {
  if (azureAudioCapture) {
    await stopAzurePronunciationAssessment();
  } else if (pronunciationProvider === "azure") {
    await startAzurePronunciationAssessment();
  } else {
    startPronunciationAssessment();
  }
});

pronunciationResult.addEventListener("click", (event) => {
  const button = event.target.closest("[data-practice-word]");
  if (!button) return;
  speak(button.dataset.practiceWord, { rate: 0.72 });
});

pronunciationProgress.addEventListener("click", (event) => {
  if (event.target.closest("#practiceWeakWords")) practiseWeakWords();
});

startRecording.addEventListener("click", () => {
  startAudioRecording();
});

stopRecording.addEventListener("click", () => {
  stopAudioRecording();
});

saveRecording.addEventListener("click", () => {
  saveCurrentRecording();
});

recordingHistory.addEventListener("click", (event) => {
  const button = event.target.closest(".play-saved-recording");
  if (!button) return;
  playSavedRecording(button.dataset.recordingId);
});

saveGoal.addEventListener("click", () => {
  state.targetBand = targetBand.value;
  state.dailyMinutes = dailyMinutes.value;
  saveState();
  renderPlan();
  renderSkills();
  renderProgress();
  renderFeedback([["Saved", `计划已保存：当前每天听说训练 ${state.dailyMinutes} 分钟，雅思 ${state.targetBand} 作为长期目标保留。`]]);
});

refreshPlan.addEventListener("click", () => {
  state.dailyMinutes = dailyMinutes.value;
  renderPlan();
});

newPrompt.addEventListener("click", () => {
  state.promptIndex = (state.promptIndex + 1) % prompts.length;
  saveState();
  renderPrompt();
  feedback.innerHTML = "";
});

analyzeAnswer.addEventListener("click", () => {
  const text = answerBox.value;
  if (text.trim().length < 20) {
    renderFeedback([["Try again", "先写或说一段完整英文回答。哪怕不完美，也要先有 4-6 句话让我分析。"]]);
    return;
  }
  renderFeedback(analyzeText(text));
  recordTodayActivity({ speakingAnalyses: 1 });
  completeFlowTask("speaking");
});

markDone.addEventListener("click", () => {
  dailyFlowTasks.forEach((task) => completeFlowTask(task.id));
  markDailyDone();
  renderProgress();
  renderSkills();
  renderFeedback([["Done", "今日训练已记录。明天继续时，先复习今天反馈里最弱的一项。"]]);
});

dailyChecklist.addEventListener("change", (event) => {
  const checkbox = event.target.closest("[data-flow-task]");
  if (!checkbox) return;
  setFlowTask(checkbox.dataset.flowTask, checkbox.checked);
});

resetDailyFlow.addEventListener("click", () => {
  state.dailyFlowDate = todayKey();
  state.dailyFlowDone = [];
  saveState();
  renderDailyFlow();
});

addExpression.addEventListener("click", () => {
  const added = addExpressionItem(
    expressionText.value,
    expressionCategory.value,
    expressionNote.value,
    materialType.value,
  );
  if (added) {
    expressionText.value = "";
    expressionNote.value = "";
  }
});

expressionText.addEventListener("keydown", (event) => {
  if (event.key === "Enter") addExpression.click();
});

materialType.addEventListener("change", () => {
  expressionText.placeholder = materialType.value === "word" ? "Example: comfortable" : "Example: Could you say that again a little more slowly?";
});

materialSearch.addEventListener("input", () => {
  renderExpressions();
});

materialFilters.addEventListener("click", (event) => {
  const button = event.target.closest("[data-material-filter]");
  if (!button) return;
  activeMaterialFilter = button.dataset.materialFilter;
  materialSearch.value = "";
  materialFilters.querySelectorAll("[data-material-filter]").forEach((filterButton) => {
    const active = filterButton === button;
    filterButton.classList.toggle("active", active);
    filterButton.classList.toggle("secondary", !active);
  });
  renderExpressions();
});

expressionList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-material-id], button[data-recording-id]");
  if (!button) return;

  if (button.classList.contains("play-library-recording")) {
    playLibraryRecording(button.dataset.recordingId);
    return;
  }

  const item = state.expressions.find((expression) => expression.id === button.dataset.materialId);
  if (!item) return;

  if (button.classList.contains("speak-expression")) {
    speak(button.dataset.speakText || item.text);
    setExpressionStatus("先听一遍，再暂停页面跟读三遍。", "neutral");
    return;
  }

  if (button.classList.contains("review-expression")) {
    const quality = Number(button.dataset.reviewQuality || 3);
    const updated = scheduleReview(item, quality, todayKey());
    Object.assign(item, updated);
    saveState();
    renderExpressions();
    recordTodayActivity({ expressionReviews: 1 });
    setExpressionStatus(`已安排 ${updated.reviewInterval} 天后复习。下一步：不用看文字，把这句话说出来。`, "success");
    return;
  }

  if (button.classList.contains("delete-expression")) {
    state.expressions = state.expressions.filter((expression) => expression.id !== item.id);
    saveState();
    renderExpressions();
    renderListeningLab();
    setExpressionStatus("已从素材库删除。", "neutral");
  }
});

copyWeeklyReport.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(buildWeeklyReportText());
    weeklyReportStatus.textContent = "周报已复制，可以直接粘贴到笔记或之后的 AI 对话里。";
    weeklyReportStatus.dataset.tone = "success";
  } catch {
    weeklyReportStatus.textContent = "复制失败，请确认浏览器允许访问剪贴板。";
    weeklyReportStatus.dataset.tone = "error";
  }
});

exportLearningData.addEventListener("click", async () => {
  exportLearningData.disabled = true;
  weeklyReportStatus.textContent = "正在整理学习记录和录音…";
  weeklyReportStatus.dataset.tone = "neutral";
  try {
    const audioEntries = await getAllRecordingBlobs();
    const audio = await Promise.all(
      audioEntries.map(async ({ id, blob }) => ({ id, type: blob.type, dataUrl: await blobToDataUrl(blob) })),
    );
    const backup = {
      exportedAt: new Date().toISOString(),
      version: 2,
      stateVersion: CURRENT_STATE_VERSION,
      note: "此完整备份包含学习记录和本地录音，可在 English Coach 的恢复备份功能中导入。",
      state,
      audio,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `english-coach-full-backup-${todayKey()}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    weeklyReportStatus.textContent = `完整备份已导出，包含 ${audio.length} 条录音。`;
    weeklyReportStatus.dataset.tone = "success";
  } catch (error) {
    weeklyReportStatus.textContent = `备份失败：${error.message || "请稍后重试"}`;
    weeklyReportStatus.dataset.tone = "error";
  } finally {
    exportLearningData.disabled = false;
  }
});

importLearningData.addEventListener("click", () => importLearningFile.click());

importLearningFile.addEventListener("change", async () => {
  const file = importLearningFile.files?.[0];
  importLearningFile.value = "";
  if (!file) return;
  if (file.size > 120 * 1024 * 1024) {
    weeklyReportStatus.textContent = "备份文件超过 120 MB，无法在浏览器中安全恢复。";
    weeklyReportStatus.dataset.tone = "error";
    return;
  }

  try {
    const payload = JSON.parse(await file.text());
    const restored = validateBackupPayload(payload, defaultState);
    const confirmed = window.confirm("恢复备份会替换当前学习记录。建议先导出当前完整备份。确定继续吗？");
    if (!confirmed) return;
    if (Array.isArray(payload.audio)) {
      const audioEntries = restored.audio.map((item) => ({ id: item.id, blob: dataUrlToBlob(item.dataUrl) }));
      await replaceRecordingBlobs(audioEntries);
    }
    state = restored.state;
    saveState();
    weeklyReportStatus.textContent = `恢复完成，已导入 ${restored.audio.length} 条录音，正在刷新…`;
    weeklyReportStatus.dataset.tone = "success";
    window.setTimeout(() => window.location.reload(), 350);
  } catch (error) {
    weeklyReportStatus.textContent = `恢复失败：${error.message || "备份文件无法读取"}`;
    weeklyReportStatus.dataset.tone = "error";
  }
});

function saveDialogueSettings() {
  state.conversationScenario = conversationScenario.value;
  state.correctionLevel = correctionLevel.value;
  state.responseLength = responseLength.value;
  state.voiceAccent = voiceAccent.value;
  state.coachSpeechRate = coachSpeechRate.value;
  state.showTranslation = showTranslation.checked;
  state.autoSpeakCoach = autoSpeakCoach.checked;
  state.continuousConversation = continuousConversation.checked;
  saveState();
  renderChat();
}

[conversationScenario, correctionLevel, responseLength, voiceAccent, coachSpeechRate].forEach((control) => {
  control.addEventListener("change", saveDialogueSettings);
});
[showTranslation, autoSpeakCoach, continuousConversation].forEach((control) => {
  control.addEventListener("change", saveDialogueSettings);
});

chatStream.addEventListener("click", (event) => {
  const button = event.target.closest("[data-save-chat-expression]");
  if (!button) return;
  addExpressionItem(button.dataset.saveChatExpression, "AI 对话", button.dataset.expressionMeaning, "sentence");
});

clearConversation.addEventListener("click", () => {
  state.chatMessages = [
    {
      role: "coach",
      text: "Hi! What would you like to talk about today? We can keep it relaxed and natural.",
      translation: "你好！今天想聊什么？我们可以轻松自然地交流。",
    },
  ];
  saveState();
  renderChat();
});

sendMessage.addEventListener("click", () => {
  sendChatMessage();
});

speakToCoach.addEventListener("click", () => {
  startSpeechInput(chatInput, () => sendChatMessage());
});

chatInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    sendChatMessage();
  }
});

quickReplies.forEach((button) => {
  button.addEventListener("click", () => {
    sendChatMessage(button.dataset.message);
  });
});

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  installApp.hidden = false;
});

installApp.addEventListener("click", async () => {
  if (!installPrompt) return;
  await installPrompt.prompt();
  installPrompt = null;
  installApp.hidden = true;
});

window.addEventListener("appinstalled", () => {
  installPrompt = null;
  installApp.hidden = true;
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./service-worker.js"));
}

renderPlan();
renderDailyFlow();
renderSkills();
renderPrompt();
renderProgress();
renderChat();
renderListeningLab();
resetPronunciationPanel();
renderRecordings();
renderExpressions();
renderWeeklyReport();
renderVoiceoverDrafts();
renderVoiceoverDerived();
checkAiService();
