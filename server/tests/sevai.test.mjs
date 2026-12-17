import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import {
  encryptVault,
  decryptVault,
  saveVault,
  loadVault,
  clearVault,
  VAULT_VERSION,
} from '../../client/src/utils/vaultEncryption.js';
import {
  SAHAYAK_SESSION_TTL_MS,
  generateSahayakPin,
  createSahayakSession,
  isSessionExpired,
  getSessionRemainingMs,
  verifySahayakPin,
  saveSahayakSession,
  loadSahayakSession,
  clearSahayakSession,
} from '../../client/src/utils/sahayakMock.js';
import {
  createSummarizerRouter,
  createLruCache,
  buildSchemeSummaryLine,
  MAX_CACHE_SIZE,
} from '../routes/schemeSummarizer.js';
import {
  validateImageDataUrl,
  createExtractDocumentRouter,
  ALLOWED_IMAGE_MIMES,
} from '../routes/extractDocument.js';
import { createTtsRouter, MAX_TTS_CHARS } from '../routes/tts.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { createApp, parseAllowedOrigins } from '../index.js';

function makeMemoryStorage() {
  const store = new Map();
  return {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
    removeItem(k) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
  };
}

async function withServer(app, fn) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

// ---------------------------------------------------------------------------
// 1. Vault Encryption (Web Crypto PBKDF2-SHA256 + AES-GCM-256 + UTF-8 Tamil)
// ---------------------------------------------------------------------------
test('vaultEncryption: Tamil and English UTF-8 round-trip with random salt and IV', async () => {
  const profile = {
    name: 'முத்துலட்சுமி பாண்டியன் (Muthulakshmi)',
    state: 'தமிழ்நாடு',
    occupation: 'விவசாயி',
    notes: 'ஆதார் + குடும்ப அட்டை 🌾',
    age: 34,
    annual_income: 65000,
  };
  const pin = '847291';

  const ct1 = await encryptVault(profile, pin);
  const ct2 = await encryptVault(profile, pin);

  const env1 = JSON.parse(ct1);
  const env2 = JSON.parse(ct2);

  assert.equal(env1.v, VAULT_VERSION);
  assert.equal(env1.alg, 'AES-GCM');
  assert.equal(env1.kdf, 'PBKDF2-SHA256');
  assert.notEqual(env1.salt, env2.salt, 'each encryption must generate a fresh random salt');
  assert.notEqual(env1.iv, env2.iv, 'each encryption must generate a fresh random IV');
  assert.notEqual(env1.ct, env2.ct, 'ciphertexts for identical plaintext must differ');
  assert.ok(!ct1.includes('Muthulakshmi') && !ct1.includes('தமிழ்நாடு'));

  const decrypted = await decryptVault(ct1, pin);
  assert.deepEqual(decrypted, profile);

  // Wrong PIN must fail authentication and return null
  const wrongPinResult = await decryptVault(ct1, '000000');
  assert.equal(wrongPinResult, null);

  // Tampered ciphertext must fail AES-GCM auth tag verification
  const tampered = JSON.parse(ct1);
  const rawCt = Buffer.from(tampered.ct, 'base64');
  rawCt[0] ^= 0xff;
  tampered.ct = rawCt.toString('base64');
  const tamperedResult = await decryptVault(JSON.stringify(tampered), pin);
  assert.equal(tamperedResult, null);

  // Empty passphrase must be rejected (no hardcoded default PIN)
  await assert.rejects(() => encryptVault(profile, ''), /non-empty/i);
  await assert.rejects(() => encryptVault(profile), /non-empty/i);
});

test('vaultEncryption: saveVault/loadVault persists Tamil profile using generated device key', async () => {
  globalThis.localStorage = makeMemoryStorage();
  try {
    clearVault();
    const profile = { name: 'ராஜன் வேலுசாமி', state: 'Tamil Nadu', age: 52 };
    await saveVault(profile);
    const loaded = await loadVault();
    assert.deepEqual(loaded, profile);

    // Ensure hardcoded demo PIN '1234' cannot decrypt a device-key vault
    const rawCipher = globalThis.localStorage.getItem('sevai_vault');
    assert.equal(await decryptVault(rawCipher, '1234'), null);
  } finally {
    delete globalThis.localStorage;
  }
});

// ---------------------------------------------------------------------------
// 2. Sahayak Mode (random PIN + genuine 1-hour expiry & auto-lockout)
// ---------------------------------------------------------------------------
test('sahayakMock: generates random 4-6 digit PINs and enforces 1-hour expiry', () => {
  assert.equal(SAHAYAK_SESSION_TTL_MS, 3_600_000);

  const pins = new Set();
  for (let i = 0; i < 20; i++) {
    const p = generateSahayakPin(6);
    assert.match(p, /^\d{6}$/);
    pins.add(p);
  }
  assert.ok(pins.size > 1, 'generated PINs must not be a static constant');
  assert.match(generateSahayakPin(4), /^\d{4}$/);
  assert.throws(() => generateSahayakPin(3), RangeError);
  assert.throws(() => generateSahayakPin(7), RangeError);

  const t0 = 1_700_000_000_000;
  const session = createSahayakSession({ now: t0 });
  assert.equal(session.expiresAt - session.createdAt, 3_600_000);
  assert.equal(isSessionExpired(session, t0 + 3_599_999), false);
  assert.equal(getSessionRemainingMs(session, t0 + 60_000), 3_540_000);

  // Wrong PIN fails
  const wrong = verifySahayakPin(session, '000000' === session.pin ? '111111' : '000000', t0 + 1000);
  assert.equal(wrong.ok, false);
  assert.equal(wrong.reason, 'invalid_pin');

  // Correct PIN before 1 hour unlocks
  const good = verifySahayakPin(session, session.pin, t0 + 5000);
  assert.equal(good.ok, true);
  assert.equal(good.session.unlocked, true);

  // At and after 1 hour: expired and rejected
  assert.equal(isSessionExpired(good.session, t0 + 3_600_000), true);
  assert.equal(getSessionRemainingMs(good.session, t0 + 3_600_000), 0);
  const expiredCheck = verifySahayakPin(session, session.pin, t0 + 3_600_000);
  assert.equal(expiredCheck.ok, false);
  assert.equal(expiredCheck.reason, 'expired');

  // sessionStorage loader auto-clears expired sessions
  globalThis.sessionStorage = makeMemoryStorage();
  try {
    saveSahayakSession(good.session);
    globalThis.sessionStorage.setItem('sevai_sahayak_beneficiary', JSON.stringify({ id: '100100' }));
    assert.ok(loadSahayakSession(t0 + 1000));
    assert.equal(loadSahayakSession(t0 + 3_600_001), null);
    assert.equal(globalThis.sessionStorage.getItem('sevai_sahayak_beneficiary'), null);
    clearSahayakSession();
  } finally {
    delete globalThis.sessionStorage;
  }
});

// ---------------------------------------------------------------------------
// 3. schemeSummarizer: null eligibility, bounded LRU (500), no error caching
// ---------------------------------------------------------------------------
test('schemeSummarizer: safely handles null eligibility, never caches transient errors, bounds LRU at 500', async () => {
  const line = buildSchemeSummaryLine({
    id: 'null-elig-1',
    name_plain: 'Test Grant',
    eligibility: null,
  });
  assert.match(line, /Eligibility: age any-any/);

  // Transient error must NOT be cached so subsequent call succeeds
  let calls = 0;
  const router = createSummarizerRouter({
    completeTextFn: async () => {
      calls += 1;
      if (calls === 1) throw new Error('upstream 503');
      return '✓ Gives ₹5000\n✓ For farmers\n✓ Aadhaar needed';
    },
  });

  const app = express();
  app.use(express.json());
  app.use('/api', router);

  await withServer(app, async (baseUrl) => {
    const payload = {
      scheme: {
        id: 'tn-001',
        name_plain: 'Farmer Relief',
        eligibility: null,
        description_simple: ['Gives ₹5000'],
      },
      language: 'en',
    };

    const r1 = await fetch(`${baseUrl}/api/summarize-scheme`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(r1.status, 200);
    const body1 = await r1.json();
    assert.equal(body1.source, 'local');
    assert.equal(router._cache.size, 0, 'transient fallback error must not be cached');

    const r2 = await fetch(`${baseUrl}/api/summarize-scheme`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(r2.status, 200);
    const body2 = await r2.json();
    assert.equal(body2.source, 'claude');
    assert.equal(router._cache.size, 1);

    // Third call should hit cache (no extra Claude call)
    const r3 = await fetch(`${baseUrl}/api/summarize-scheme`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(r3.status, 200);
    assert.equal(calls, 2);
  });

  // LRU cache max 500 entries and recency ordering
  assert.equal(MAX_CACHE_SIZE, 500);
  const lru = createLruCache(MAX_CACHE_SIZE);
  for (let i = 0; i < 500; i++) {
    lru.set(`k${i}`, i);
  }
  assert.equal(lru.size, 500);
  // Touch k0 so k1 becomes the least recently used
  assert.equal(lru.get('k0'), 0);
  lru.set('k500', 500);
  assert.equal(lru.size, 500);
  assert.equal(lru.has('k0'), true, 'recently accessed k0 must stay cached');
  assert.equal(lru.has('k1'), false, 'least recently used k1 must be evicted');
  assert.equal(lru.has('k500'), true);
});

// ---------------------------------------------------------------------------
// 4. extractDocument: strict MIME allowlist (reject SVG!) & size limits
// ---------------------------------------------------------------------------
test('extractDocument: strictly allows jpeg/png/webp and rejects svg and invalid payloads', async () => {
  assert.deepEqual([...ALLOWED_IMAGE_MIMES].sort(), ['image/jpeg', 'image/png', 'image/webp']);

  const svgUrl = `data:image/svg+xml;base64,${Buffer.from('<svg><script>alert(1)</script></svg>').toString('base64')}`;
  const svgCheck = validateImageDataUrl(svgUrl);
  assert.equal(svgCheck.ok, false);
  assert.equal(svgCheck.status, 400);

  const gifCheck = validateImageDataUrl('data:image/gif;base64,R0lGODlhAQABAAAAACw=');
  assert.equal(gifCheck.ok, false);
  assert.equal(gifCheck.status, 400);

  const pngUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=';
  assert.equal(validateImageDataUrl(pngUrl).ok, true);
  assert.equal(validateImageDataUrl('data:image/jpeg;base64,/9j/4AAQSkZJRg==').ok, true);
  assert.equal(validateImageDataUrl('data:image/webp;base64,UklGRh4AAABXRUJQVlA4').ok, true);

  const app = express();
  app.use(express.json());
  app.use('/api', createExtractDocumentRouter({ getClaudeFn: () => null }));

  await withServer(app, async (baseUrl) => {
    const bad = await fetch(`${baseUrl}/api/extract-document`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: svgUrl }),
    });
    assert.equal(bad.status, 400);

    const ok = await fetch(`${baseUrl}/api/extract-document`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: pngUrl }),
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.source, 'mock');
  });
});

// ---------------------------------------------------------------------------
// 5. TTS length limits, rate limiter, and CORS allowlist
// ---------------------------------------------------------------------------
test('tts: enforces text length limit', async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', createTtsRouter());

  await withServer(app, async (baseUrl) => {
    const empty = await fetch(`${baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '   ' }),
    });
    assert.equal(empty.status, 400);

    const tooLong = await fetch(`${baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'a'.repeat(MAX_TTS_CHARS + 1) }),
    });
    assert.equal(tooLong.status, 413);
  });
});

test('rateLimiter and CORS allowlist enforce limits and origins', async () => {
  assert.deepEqual(parseAllowedOrigins(undefined), [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ]);
  assert.deepEqual(parseAllowedOrigins('https://sevai.example, http://localhost:5173'), [
    'https://sevai.example',
    'http://localhost:5173',
  ]);

  let currentTime = 1_000_000;
  const limiter = createRateLimiter({
    windowMs: 10_000,
    maxRequests: 2,
    now: () => currentTime,
  });

  const app = createApp({
    allowedOrigins: ['http://localhost:5173'],
    rateLimiter: limiter,
  });

  await withServer(app, async (baseUrl) => {
    // Allowed origin receives ACAO header
    const allowedCors = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(allowedCors.headers.get('access-control-allow-origin'), 'http://localhost:5173');

    // Disallowed origin does NOT receive ACAO header
    const blockedCors = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(blockedCors.headers.get('access-control-allow-origin'), null);

    // Rate limiting on /api/extract-document: 2 allowed, 3rd gets 429
    const pngUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=';
    const reqInit = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: pngUrl }),
    };
    const r1 = await fetch(`${baseUrl}/api/extract-document`, reqInit);
    const r2 = await fetch(`${baseUrl}/api/extract-document`, reqInit);
    const r3 = await fetch(`${baseUrl}/api/extract-document`, reqInit);

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429);
    assert.ok(Number(r3.headers.get('retry-after')) >= 1);

    // Window expiry resets counter
    currentTime += 10_001;
    const r4 = await fetch(`${baseUrl}/api/extract-document`, reqInit);
    assert.equal(r4.status, 200);
  });
});
