import { env } from '../config/env.js';
import { ApiError } from '../utils/helpers.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Calls Gemini from the backend only - the API key never reaches the browser. */
export async function askGemini({ system, history }) {
  if (!env.GEMINI_API_KEY) throw new ApiError(503, 'AI assistant is not configured');
  const contents = history.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  while (contents.length && contents[0].role !== 'user') contents.shift();
  if (!contents.length) throw new ApiError(400, 'Please type a message first');

  const generationConfig = { temperature: 0.4, maxOutputTokens: 1200 };
  if (/2\.5-flash/.test(env.GEMINI_MODEL)) generationConfig.thinkingConfig = { thinkingBudget: 0 };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL}:generateContent`;
  const body = JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, generationConfig });

  let lastErr;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25_000);
    try {
      const resp = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY }, body, signal: ctrl.signal });
      if ([429, 500, 503].includes(resp.status) && attempt === 0) { await sleep(900); continue; }
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new ApiError(502, json?.error?.message || `AI provider error (${resp.status})`);
      const text = (json.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
      if (!text) throw new ApiError(502, 'The AI returned an empty response');
      return text;
    } catch (e) {
      lastErr = e;
      if (e?.name === 'AbortError') lastErr = new ApiError(504, 'The AI took too long to respond');
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr instanceof ApiError ? lastErr : new ApiError(502, 'AI provider is unavailable');
}

/* ---------- helpers that read budget / guests from the chat so the maths is done by code, not guessed ---------- */
const BN = '০১২৩৪৫৬৭৮৯';
const toAscii = (s) => String(s).replace(/[০-৯]/g, (d) => BN.indexOf(d));
const toNum = (s) => Number(String(s).replace(/,/g, ''));

export function extractNeeds(messages) {
  const users = messages.filter((m) => m.role === 'user').map((m) => toAscii(m.content));
  let guests = null;
  let budget = null;
  for (const text of [...users].reverse()) {
    if (guests == null) {
      const g = text.match(/(\d[\d,]*)\s*(?:guests?|people|persons?|pax|attendees|জন|অতিথি|মেহমান|লোক)/i) || text.match(/(?:guests?|for)\s*[:\-]?\s*(\d{1,5})\b/i);
      if (g) guests = toNum(g[1]);
    }
    if (budget == null) {
      const b =
        text.match(/(?:budget|বাজেট)[^\d]{0,20}(\d[\d,]*(?:\.\d+)?)\s*(k|হাজার|lakh|lac|লাখ)?/i) ||
        text.match(/(\d[\d,]*(?:\.\d+)?)\s*(k|হাজার|lakh|lac|লাখ)?\s*(?:bdt|tk|taka|টাকা|৳)/i) ||
        text.match(/৳\s*(\d[\d,]*(?:\.\d+)?)\s*(k|হাজার|lakh|lac|লাখ)?/i);
      if (b) {
        const unit = (b[2] || '').toLowerCase();
        const mult = /^(lakh|lac|লাখ)$/.test(unit) ? 100000 : /^(k|হাজার)$/.test(unit) ? 1000 : 1;
        budget = toNum(b[1]) * mult;
      }
    }
  }
  return { guests, budget };
}

export const hasBengali = (s) => /[\u0980-\u09FF]/.test(s || '');
