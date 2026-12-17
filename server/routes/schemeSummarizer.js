import { Router } from 'express';
import { completeText } from '../middleware/claudeClient.js';

export const MAX_CACHE_SIZE = 500;
export const MAX_SCHEME_PAYLOAD_CHARS = 16_000;

const systemPromptFor = (language) => {
  const langName = language === 'ta' ? 'Tamil' : 'English';
  return `You are explaining a government scheme to a 30-year-old farmer in rural Tamil Nadu who completed Class 5 education. Language: ${langName}. Write exactly 3 bullet points. Each bullet point must be one short sentence. Use simple words. Format: ✓ [sentence]. Cover: what it gives, who can get it, what one document is needed.`;
};

// Conservative local fallback when no API key is set or a transient error occurs.
export const localFallback = (scheme) => {
  const bullets = (Array.isArray(scheme.description_simple) ? scheme.description_simple : [])
    .slice(0, 3)
    .map((b) => `✓ ${b}`);
  const audio_text = bullets.map((b) => b.replace(/^✓\s*/, '')).join('. ');
  return { bullets, audio_text, source: 'local' };
};

export const buildSchemeSummaryLine = (scheme) => {
  const elig = scheme.eligibility && typeof scheme.eligibility === 'object'
    ? scheme.eligibility
    : {};
  const minAge = elig.min_age ?? 'any';
  const maxAge = elig.max_age ?? 'any';
  const casteList = Array.isArray(elig.caste_required) ? elig.caste_required : [];
  const docs = Array.isArray(scheme.documents_required) ? scheme.documents_required : [];

  return [
    `Name: ${scheme.name_plain || ''}`,
    `Official: ${scheme.name_official || ''}`,
    `Benefit: ₹${scheme.benefit_amount ?? 'varies'} (${scheme.benefit_type || 'assistance'})`,
    `Eligibility: age ${minAge}-${maxAge}`,
    elig.income_max_annual ? `Income under ₹${elig.income_max_annual}` : 'Any income',
    elig.gender ? `Gender: ${elig.gender}` : '',
    casteList.length ? `Caste: ${casteList.join('/')}` : '',
    `Documents: ${docs.join(', ')}`,
    `Description: ${scheme.description_long || ''}`,
  ]
    .filter(Boolean)
    .join('\n');
};

export function createLruCache(maxSize = MAX_CACHE_SIZE) {
  const map = new Map();
  return {
    get(key) {
      if (!map.has(key)) return undefined;
      const val = map.get(key);
      // Refresh recency for LRU ordering
      map.delete(key);
      map.set(key, val);
      return val;
    },
    set(key, val) {
      if (map.has(key)) {
        map.delete(key);
      } else if (map.size >= maxSize) {
        map.delete(map.keys().next().value);
      }
      map.set(key, val);
    },
    has(key) {
      return map.has(key);
    },
    get size() {
      return map.size;
    },
    clear() {
      map.clear();
    },
  };
}

export function createSummarizerRouter({
  completeTextFn = completeText,
  maxCacheSize = MAX_CACHE_SIZE,
} = {}) {
  const router = Router();
  const cache = createLruCache(maxCacheSize);

  router.post('/summarize-scheme', async (req, res) => {
    const { scheme, language = 'ta' } = req.body || {};
    if (!scheme || typeof scheme !== 'object' || !scheme.id) {
      return res.status(400).json({ error: 'scheme required' });
    }

    const serializedLen = JSON.stringify(scheme).length;
    if (serializedLen > MAX_SCHEME_PAYLOAD_CHARS) {
      return res.status(413).json({ error: 'scheme payload exceeds maximum allowed size' });
    }

    const lang = language === 'en' ? 'en' : 'ta';
    const key = `${String(scheme.id)}:${lang}`;
    const cached = cache.get(key);
    if (cached) return res.json(cached);

    const schemeLine = buildSchemeSummaryLine(scheme);

    try {
      const text = await completeTextFn({
        system: systemPromptFor(lang),
        user: `Scheme:\n${schemeLine}\n\nReturn 3 bullet points only.`,
        max_tokens: 300,
        temperature: 0.4,
      });
      const lines = text
        .split(/\n+/)
        .map((l) => l.trim())
        .filter(Boolean)
        .filter((l) => l.startsWith('✓') || /^[-•]/.test(l) || l.length > 3)
        .slice(0, 3);
      const bullets = lines.map((l) => (l.startsWith('✓') ? l : `✓ ${l.replace(/^[-•\s]+/, '')}`));
      const audio_text = bullets.map((b) => b.replace(/^✓\s*/, '')).join('. ');
      const out = { bullets, audio_text, source: 'claude' };
      cache.set(key, out);
      return res.json(out);
    } catch {
      // Never cache transient fallback errors so future calls recover once Claude is available.
      const out = localFallback(scheme);
      return res.json(out);
    }
  });

  router._cache = cache;
  return router;
}

export default createSummarizerRouter();
