import { Router } from 'express';
import crypto from 'crypto';

export const MAX_TTS_CHARS = 1500;
const MAX_CACHE = 60;

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

export function createTtsRouter() {
  const router = Router();
  // In-memory LRU audio cache: md5(text+lang) -> Buffer
  const cache = new Map();

  router.post('/tts', async (req, res) => {
    const { text, language = 'ta' } = req.body || {};
    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'text required' });
    }
    const cleanText = text.trim();
    if (cleanText.length > MAX_TTS_CHARS) {
      return res.status(413).json({ error: 'text_too_long', max_length: MAX_TTS_CHARS });
    }

    const apiKey = process.env.ELEVENLABS_API_KEY;
    // Matilda (premade, free tier, strong Tamil pronunciation)
    const voiceId = process.env.ELEVENLABS_VOICE_ID || 'XrExE9yKIg1WjnnlVkGX';

    if (!apiKey) {
      return res.status(503).json({ error: 'audio_unavailable', reason: 'no_api_key' });
    }

    const cacheKey = md5(cleanText + language);
    if (cache.has(cacheKey)) {
      const buf = cache.get(cacheKey);
      cache.delete(cacheKey);
      cache.set(cacheKey, buf);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', String(buf.length));
      res.setHeader('X-Cache', 'HIT');
      return res.send(buf);
    }

    try {
      // Use eleven_multilingual_v2 for Tamil + English in the same voice
      const elRes = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?optimize_streaming_latency=3`,
        {
          method: 'POST',
          headers: {
            'xi-api-key': apiKey,
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg',
          },
          body: JSON.stringify({
            text: cleanText,
            model_id: 'eleven_multilingual_v2',
            voice_settings: {
              stability: 0.55,
              similarity_boost: 0.8,
              style: 0.0,
              use_speaker_boost: true,
            },
          }),
        },
      );

      if (!elRes.ok) {
        const errText = await elRes.text().catch(() => '');
        console.error(`[TTS] ElevenLabs ${elRes.status}:`, errText.slice(0, 200));
        return res.status(503).json({ error: 'audio_unavailable', status: elRes.status });
      }

      const arrayBuf = await elRes.arrayBuffer();
      const buf = Buffer.from(arrayBuf);

      if (cache.size >= MAX_CACHE) {
        cache.delete(cache.keys().next().value);
      }
      cache.set(cacheKey, buf);

      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', String(buf.length));
      res.setHeader('X-Cache', 'MISS');
      return res.send(buf);
    } catch (err) {
      console.error('[TTS] Error:', err.message);
      return res.status(503).json({ error: 'audio_unavailable' });
    }
  });

  return router;
}

export default createTtsRouter();
