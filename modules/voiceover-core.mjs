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
  const duration = [30, 60, 90].includes(Number(settings.duration)) ? Number(settings.duration) : 60;
  return [
    "请把下面的中文内容改写成自然、可信、适合真人口播的英文短视频脚本。",
    `风格：${style}`,
    `目标受众：${audience}`,
    `目标时长：约 ${duration} 秒`,
    "要求：忠于原意；不要逐字硬译；使用适合朗读的短句和自然连接；保留事实边界；不要虚构数据；先给一句英文标题和一句抓人的开场，再给完整英文口播稿，最后列出 3-6 个值得学习的中英表达。",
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
  return {
    source: cleanText(source, 2_400),
    title: cleanText(result.title, 240),
    hook,
    script,
    notes: cleanText(result.notes, 1_200),
    keywords,
    captions: segmentVoiceoverCaptions(spokenText),
    durationSeconds: estimateVoiceoverSeconds(spokenText),
    settings: {
      style: styleLabels[settings.style] ? settings.style : "natural",
      audience: audienceLabels[settings.audience] ? settings.audience : "global",
      duration: [30, 60, 90].includes(Number(settings.duration)) ? Number(settings.duration) : 60,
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
