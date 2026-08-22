const styleLabels = {
  natural: "自然口语",
  knowledge: "知识科普",
  story: "故事叙述",
  opinion: "观点评论",
};

const audienceLabels = {
  global: "普通国际受众",
  learners: "英语学习者",
  professional: "职场专业受众",
};

const formatLabels = {
  youtube_short: "YouTube Shorts",
  youtube_video: "YouTube 长视频",
  general: "通用英文口播",
};

const allowedDurations = [30, 60, 90, 180, 300];
const allowedStages = ["idea", "draft", "ready", "published"];

function cleanText(value, maxLength = 8_000) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

export function estimateVoiceoverSeconds(script, wordsPerMinute = 145) {
  const words = cleanText(script).split(/\s+/).filter(Boolean).length;
  if (!words) return 0;
  return Math.max(1, Math.round((words / Math.max(80, Number(wordsPerMinute) || 145)) * 60));
}

export function segmentVoiceoverCaptions(script, maxWords = 9) {
  const text = cleanText(script);
  if (!text) return [];
  const limit = Math.max(4, Math.min(Number(maxWords) || 9, 14));
  const sentences = text.match(/[^.!?]+[.!?]?/g) || [text];
  const captions = [];

  for (const sentence of sentences) {
    const words = sentence.trim().split(/\s+/).filter(Boolean);
    for (let index = 0; index < words.length; index += limit) {
      captions.push(words.slice(index, index + limit).join(" "));
    }
  }
  return captions.filter(Boolean).slice(0, 80);
}

export function composeVoiceoverText(result) {
  const hook = cleanText(result?.hook, 800);
  const script = cleanText(result?.script, 12_000);
  if (!hook) return script;
  if (!script) return hook;
  const normalizedHook = hook.toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/g, "");
  const normalizedOpening = script.toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/g, "");
  return normalizedOpening.startsWith(normalizedHook) ? script : `${hook}\n\n${script}`;
}

export function buildVoiceoverPrompt(source, settings = {}) {
  const chinese = cleanText(source, 2_400);
  const style = styleLabels[settings.style] || styleLabels.natural;
  const audience = audienceLabels[settings.audience] || audienceLabels.global;
  const format = formatLabels[settings.format] || formatLabels.youtube_short;
  const duration = allowedDurations.includes(Number(settings.duration)) ? Number(settings.duration) : 60;
  return [
    "请把下面的中文内容改写成自然、可信、适合真人口播的英文 YouTube 脚本。",
    `内容形态：${format}`,
    `风格：${style}`,
    `目标受众：${audience}`,
    `目标时长：约 ${duration} 秒`,
    "要求：忠于原意；不要逐字硬译；使用适合朗读的短句和自然连接；保留事实边界；不要虚构数据。",
    "请输出英文标题、开场钩子、完整口播稿、3 个 YouTube 标题备选、视频简介、缩略图短文案、标签、结尾互动、B-roll 分镜建议，以及 3-6 个值得学习的中英表达。长视频还需给出章节建议。",
    "",
    "中文原稿：",
    chinese,
  ].join("\n");
}

export function normalizeVoiceoverResult(input, source = "", settings = {}) {
  const result = input && typeof input === "object" ? input : {};
  const script = cleanText(result.script, 12_000);
  const hook = cleanText(result.hook, 800);
  const spokenText = composeVoiceoverText({ hook, script });
  const keywords = Array.isArray(result.keywords)
    ? result.keywords
        .filter((item) => item && typeof item === "object")
        .slice(0, 8)
        .map((item) => ({
          english: cleanText(item.english, 240),
          chinese: cleanText(item.chinese, 240),
        }))
        .filter((item) => item.english)
    : [];
  const youtubeInput = result.youtube && typeof result.youtube === "object" ? result.youtube : {};
  const youtube = {
    titles: Array.isArray(youtubeInput.titles)
      ? youtubeInput.titles.map((item) => cleanText(item, 240)).filter(Boolean).slice(0, 5)
      : [],
    description: cleanText(youtubeInput.description, 5_000),
    thumbnailText: cleanText(youtubeInput.thumbnailText, 120),
    hashtags: Array.isArray(youtubeInput.hashtags)
      ? youtubeInput.hashtags.map((item) => cleanText(item, 80)).filter(Boolean).slice(0, 12)
      : [],
    callToAction: cleanText(youtubeInput.callToAction, 600),
  };
  const broll = Array.isArray(result.broll)
    ? result.broll
        .filter((item) => item && typeof item === "object")
        .slice(0, 16)
        .map((item) => ({
          cue: cleanText(item.cue, 300),
          visual: cleanText(item.visual, 600),
        }))
        .filter((item) => item.cue || item.visual)
    : [];
  const chapters = Array.isArray(result.chapters)
    ? result.chapters
        .filter((item) => item && typeof item === "object")
        .slice(0, 20)
        .map((item) => ({
          seconds: Math.max(0, Math.round(Number(item.seconds) || 0)),
          title: cleanText(item.title, 240),
        }))
        .filter((item) => item.title)
        .sort((a, b) => a.seconds - b.seconds)
    : [];
  return {
    source: cleanText(source, 2_400),
    title: cleanText(result.title, 240),
    hook,
    script,
    notes: cleanText(result.notes, 1_200),
    keywords,
    youtube,
    broll,
    chapters,
    stage: allowedStages.includes(result.stage) ? result.stage : "draft",
    publishedUrl: cleanText(result.publishedUrl, 500),
    captions: segmentVoiceoverCaptions(spokenText),
    durationSeconds: estimateVoiceoverSeconds(spokenText),
    settings: {
      style: styleLabels[settings.style] ? settings.style : "natural",
      audience: audienceLabels[settings.audience] ? settings.audience : "global",
      format: formatLabels[settings.format] ? settings.format : "youtube_short",
      duration: allowedDurations.includes(Number(settings.duration)) ? Number(settings.duration) : 60,
    },
  };
}

export function formatVoiceoverForClipboard(result) {
  const normalized = normalizeVoiceoverResult(result, result?.source, result?.settings);
  const sections = [
    normalized.title,
    composeVoiceoverText(normalized),
  ].filter(Boolean);
  if (normalized.keywords.length) {
    sections.push(`Key expressions\n${normalized.keywords.map((item) => `- ${item.english}${item.chinese ? ` — ${item.chinese}` : ""}`).join("\n")}`);
  }
  return sections.join("\n\n");
}

function formatSrtTime(totalSeconds) {
  const milliseconds = Math.max(0, Math.round(totalSeconds * 1_000));
  const hours = String(Math.floor(milliseconds / 3_600_000)).padStart(2, "0");
  const minutes = String(Math.floor((milliseconds % 3_600_000) / 60_000)).padStart(2, "0");
  const seconds = String(Math.floor((milliseconds % 60_000) / 1_000)).padStart(2, "0");
  const ms = String(milliseconds % 1_000).padStart(3, "0");
  return `${hours}:${minutes}:${seconds},${ms}`;
}

export function buildSrt(result) {
  const normalized = normalizeVoiceoverResult(result, result?.source, result?.settings);
  const captions = normalized.captions;
  if (!captions.length) return "";
  const totalSeconds = Math.max(normalized.durationSeconds, captions.length);
  const totalWords = captions.reduce((sum, caption) => sum + caption.split(/\s+/).filter(Boolean).length, 0);
  let cursor = 0;
  return captions
    .map((caption, index) => {
      const wordCount = caption.split(/\s+/).filter(Boolean).length;
      const share = totalWords ? wordCount / totalWords : 1 / captions.length;
      const duration = Math.max(0.9, totalSeconds * share);
      const start = cursor;
      cursor = index === captions.length - 1 ? totalSeconds : Math.min(totalSeconds, cursor + duration);
      return `${index + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(cursor)}\n${caption}`;
    })
    .join("\n\n");
}

export function formatYouTubePackage(result) {
  const normalized = normalizeVoiceoverResult(result, result?.source, result?.settings);
  const parts = [];
  if (normalized.youtube.titles.length) {
    parts.push(`TITLE OPTIONS\n${normalized.youtube.titles.map((title, index) => `${index + 1}. ${title}`).join("\n")}`);
  }
  if (normalized.youtube.description) parts.push(`DESCRIPTION\n${normalized.youtube.description}`);
  if (normalized.youtube.thumbnailText) parts.push(`THUMBNAIL TEXT\n${normalized.youtube.thumbnailText}`);
  if (normalized.youtube.hashtags.length) parts.push(`HASHTAGS\n${normalized.youtube.hashtags.join(" ")}`);
  if (normalized.youtube.callToAction) parts.push(`CALL TO ACTION\n${normalized.youtube.callToAction}`);
  if (normalized.chapters.length) {
    parts.push(`CHAPTERS\n${normalized.chapters.map((item) => `${Math.floor(item.seconds / 60)}:${String(item.seconds % 60).padStart(2, "0")} ${item.title}`).join("\n")}`);
  }
  return parts.join("\n\n");
}
