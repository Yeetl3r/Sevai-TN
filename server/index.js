import 'dotenv/config';
import { pathToFileURL } from 'url';
import express from 'express';
import cors from 'cors';
import intentExtraction from './routes/intentExtraction.js';
import schemeSummarizer from './routes/schemeSummarizer.js';
import tts from './routes/tts.js';
import extractDocument from './routes/extractDocument.js';
import { getClaude, MODEL } from './middleware/claudeClient.js';
import { createRateLimiter } from './middleware/rateLimit.js';

export const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

export function parseAllowedOrigins(raw = process.env.ALLOWED_ORIGINS) {
  if (!raw || typeof raw !== 'string') return [...DEFAULT_ALLOWED_ORIGINS];
  const parsed = raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : [...DEFAULT_ALLOWED_ORIGINS];
}

export function createApp({
  allowedOrigins = parseAllowedOrigins(),
  rateLimiter = createRateLimiter(),
} = {}) {
  const app = express();
  const originSet = new Set(allowedOrigins);

  app.use(
    cors({
      origin(origin, callback) {
        // Allow same-origin / non-browser clients (no Origin header) and allowlisted origins
        if (!origin || originSet.has(origin)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
    }),
  );

  app.use(express.json({ limit: '2mb' }));

  // Health check — not rate-limited
  app.get('/api/health', (_, res) => {
    const hasKey = !!getClaude();
    res.json({
      ok: true,
      model: MODEL,
      claude_configured: hasKey,
      message: hasKey
        ? 'Claude API wired up and ready'
        : 'No ANTHROPIC_API_KEY configured; server running in local fallback mode',
    });
  });

  // Apply per-IP rate limiting to all paid external API routes
  app.use('/api/extract-document', rateLimiter);
  app.use('/api/extract-intent', rateLimiter);
  app.use('/api/summarize-scheme', rateLimiter);
  app.use('/api/tts', rateLimiter);

  // Mount all routes under /api
  app.use('/api', intentExtraction);
  app.use('/api', schemeSummarizer);
  app.use('/api', tts);
  app.use('/api', extractDocument);

  return app;
}

const app = createApp();
export default app;

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const PORT = process.env.PORT || 5000;
  app.listen(PORT, () => {
    console.log(`\nSevai-TN server listening on http://localhost:${PORT}`);
    if (!getClaude()) {
      console.log('  [info] No ANTHROPIC_API_KEY set; using local fallbacks for summaries, intent, and OCR.');
      console.log('  [info] Add ANTHROPIC_API_KEY to server/.env to enable live Claude API calls.');
    } else {
      console.log(`  [ok] Claude model: ${MODEL}`);
    }
  });
}
