import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const root = process.cwd();
const env = await loadEnvironment();
const port = Number(env.PORT || 4173);
const deepSeekApiKey = env.DEEPSEEK_API_KEY || "";
const deepSeekModel = env.DEEPSEEK_MODEL || "deepseek-v4-flash";
const deepSeekBaseUrl = (env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\/$/, "");
const azureSpeechKey = env.AZURE_SPEECH_KEY || "";
const azureSpeechRegion = env.AZURE_SPEECH_REGION || "";
const azureSpeechConfigured = Boolean(azureSpeechKey && /^[a-z0-9-]+$/i.test(azureSpeechRegion));

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

async function loadEnvironment() {
  const values = { ...process.env };
  try {
    const source = await readFile(join(root, ".env"), "utf8");
    source.split(/\r?\n/).forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return;
      const separator = trimmed.indexOf("=");
      if (separator < 1) return;
      const key = trimmed.slice(0, separator).trim();
      const value = trimmed.slice(separator + 1).trim().replace(/^['"]|['"]$/g, "");
      if (!(key in values)) values[key] = value;
    });
  } catch {
    // .env is optional; the app keeps its local coaching fallback without it.
  }
  return values;
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request, maxBytes = 120_000) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > maxBytes) throw new Error("Request body is too large");
  }
  return JSON.parse(body || "{}");
}

async function readBinaryBody(request, maxBytes = 2_500_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("Audio is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function cleanMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((message) => ["user", "assistant"].includes(message?.role) && typeof message.content === "string")
    .slice(-16)
    .map((message) => ({ role: message.role, content: message.content.slice(0, 4000) }));
}

function buildCoachSystemPrompt(settings = {}) {
  const scenario = String(settings.scenario || "daily conversation").slice(0, 80);
  const correctionLevel = ["free", "gentle", "strict"].includes(settings.correctionLevel)
    ? settings.correctionLevel
    : "gentle";
  const responseLength = ["short", "medium"].includes(settings.responseLength) ? settings.responseLength : "short";

  return `You are a warm, natural English conversation coach for a Chinese learner whose current priority is real speaking and listening, not IELTS test tricks.
Current scenario: ${scenario}.
Correction mode: ${correctionLevel}.
Response length: ${responseLength}.

Sound like a real person. React to the meaning first, share a small relevant thought when natural, and ask exactly one specific follow-up question. Avoid numbered teaching templates, repetitive praise, generic motivational language, and robotic phrases such as "Good start".

Correction rules:
- free: keep the conversation flowing; only correct language that blocks understanding.
- gentle: correct at most one important issue after responding naturally.
- strict: provide a concise natural rewrite and a short reason, then ask the learner to try again.

Return valid json only with this shape:
{
  "reply": "natural English reply",
  "translation": "concise Chinese meaning of the reply",
  "correction": null or {"original":"learner text","improved":"natural rewrite","explanation":"short Chinese explanation"},
  "usefulExpressions": [{"text":"reusable English phrase","meaning":"Chinese meaning"}],
  "nextQuestion": "the same specific follow-up question included naturally in reply"
}
Keep usefulExpressions to 0-2 items. Do not use markdown.`;
}

async function callDeepSeek(payload) {
  const messages = cleanMessages(payload.messages);
  if (!messages.length) throw new Error("No valid conversation messages");

  const upstream = await fetch(`${deepSeekBaseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${deepSeekApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: deepSeekModel,
      messages: [{ role: "system", content: buildCoachSystemPrompt(payload.settings) }, ...messages],
      response_format: { type: "json_object" },
      temperature: 0.85,
      max_tokens: 700,
      stream: false,
      thinking: { type: "disabled" },
    }),
  });

  const data = await upstream.json().catch(() => ({}));
  if (!upstream.ok) {
    const message = data?.error?.message || `DeepSeek request failed (${upstream.status})`;
    throw new Error(message);
  }

  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error("DeepSeek returned an empty response");
  const result = JSON.parse(content);
  if (!result.reply) throw new Error("DeepSeek response did not include a reply");
  return {
    reply: String(result.reply),
    translation: String(result.translation || ""),
    correction: result.correction && result.correction.improved ? result.correction : null,
    usefulExpressions: Array.isArray(result.usefulExpressions) ? result.usefulExpressions.slice(0, 2) : [],
    nextQuestion: String(result.nextQuestion || ""),
    model: deepSeekModel,
  };
}

async function callAzurePronunciation(audio, referenceText, locale) {
  const assessment = Buffer.from(JSON.stringify({
    ReferenceText: referenceText,
    GradingSystem: "HundredMark",
    Granularity: "Phoneme",
    Dimension: "Comprehensive",
    EnableMiscue: true,
    EnableProsodyAssessment: locale === "en-US",
  }), "utf8").toString("base64");
  const endpoint = new URL(`https://${azureSpeechRegion}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1`);
  endpoint.searchParams.set("language", locale);
  endpoint.searchParams.set("format", "detailed");

  const upstream = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": azureSpeechKey,
      "Pronunciation-Assessment": assessment,
      "Content-Type": "audio/wav; codecs=audio/pcm; samplerate=16000",
      Accept: "application/json",
    },
    body: audio,
  });
  const data = await upstream.json().catch(() => ({}));
  if (!upstream.ok) throw new Error(data?.DisplayText || `Azure Speech request failed (${upstream.status})`);

  const best = data?.NBest?.[0];
  const scores = best?.PronunciationAssessment;
  if (!best || !scores) throw new Error("Azure Speech did not return pronunciation scores");
  const words = (best.Words || []).map((word) => ({
    word: word.Word || "",
    accuracyScore: Number(word.PronunciationAssessment?.AccuracyScore || 0),
    errorType: word.PronunciationAssessment?.ErrorType || "None",
    phonemes: (word.Phonemes || []).map((phoneme) => ({
      phoneme: phoneme.Phoneme || "",
      accuracyScore: Number(phoneme.PronunciationAssessment?.AccuracyScore || 0),
    })),
  }));
  return {
    provider: "azure",
    transcript: best.Display || data.DisplayText || "",
    score: Math.round(Number(scores.PronScore || scores.AccuracyScore || 0)),
    accuracyScore: Math.round(Number(scores.AccuracyScore || 0)),
    fluencyScore: Math.round(Number(scores.FluencyScore || 0)),
    completenessScore: Math.round(Number(scores.CompletenessScore || 0)),
    prosodyScore: scores.ProsodyScore == null ? null : Math.round(Number(scores.ProsodyScore)),
    words,
  };
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/config") {
    sendJson(response, 200, {
      deepSeekConfigured: Boolean(deepSeekApiKey),
      model: deepSeekApiKey ? deepSeekModel : null,
      pronunciationProvider: azureSpeechConfigured ? "azure" : "browser",
      azureSpeechConfigured,
    });
    return true;
  }

  if (request.method === "POST" && url.pathname === "/api/pronunciation") {
    if (!azureSpeechConfigured) {
      sendJson(response, 503, { error: "Azure Speech is not configured", fallback: true });
      return true;
    }
    try {
      const referenceText = String(url.searchParams.get("reference") || "").trim().slice(0, 500);
      const locale = ["en-US", "en-GB"].includes(url.searchParams.get("locale"))
        ? url.searchParams.get("locale")
        : "en-US";
      if (!referenceText) throw new Error("Reference text is required");
      const audio = await readBinaryBody(request);
      if (audio.length < 1_000) throw new Error("Audio is too short");
      sendJson(response, 200, await callAzurePronunciation(audio, referenceText, locale));
    } catch (error) {
      sendJson(response, 502, { error: error.message || "Pronunciation assessment failed", fallback: true });
    }
    return true;
  }

  if (request.method === "POST" && url.pathname === "/api/chat") {
    if (!deepSeekApiKey) {
      sendJson(response, 503, { error: "DEEPSEEK_API_KEY is not configured", fallback: true });
      return true;
    }
    try {
      const payload = await readJsonBody(request);
      sendJson(response, 200, await callDeepSeek(payload));
    } catch (error) {
      sendJson(response, 502, { error: error.message || "AI coach request failed", fallback: true });
    }
    return true;
  }

  return false;
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", `http://${request.headers.host}`);
    if (url.pathname.startsWith("/api/") && (await handleApi(request, response, url))) return;

    const pathname = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    const filePath = normalize(join(root, pathname));
    if (!filePath.startsWith(root)) {
      response.writeHead(403);
      response.end("Forbidden");
      return;
    }

    const data = await readFile(filePath);
    response.writeHead(200, {
      "Content-Type": mimeTypes[extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    response.end(data);
  } catch {
    response.writeHead(404);
    response.end("Not found");
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`English Coach is running at http://127.0.0.1:${port}`);
  console.log(deepSeekApiKey ? `DeepSeek enabled with ${deepSeekModel}` : "DeepSeek disabled: add DEEPSEEK_API_KEY to .env");
  console.log(azureSpeechConfigured ? `Azure Speech enabled in ${azureSpeechRegion}` : "Azure Speech disabled: add AZURE_SPEECH_KEY and AZURE_SPEECH_REGION to .env");
});
