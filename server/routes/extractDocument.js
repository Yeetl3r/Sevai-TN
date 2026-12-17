/**
 * extractDocument.js
 * POST /api/extract-document
 * Accepts a base64 data-URL image (JPEG, PNG, or WEBP only), sends it to
 * Claude Vision when ANTHROPIC_API_KEY is configured, and returns structured
 * document fields. Falls back to a deterministic mock when unconfigured.
 */
import { Router } from 'express';
import { getClaude, MODEL } from '../middleware/claudeClient.js';

export const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

// ~1.5 MB decoded image inside the 2 MB JSON envelope
export const MAX_IMAGE_DATA_URL_CHARS = 2 * 1024 * 1024;

const SYSTEM_PROMPT =
  'You are an OCR assistant extracting data from an Indian government ID document (Aadhaar, Voter ID, Ration card, PAN, etc.). ' +
  'Return ONLY a single valid JSON object with these fields (use null for anything unreadable): ' +
  '{ "name": string|null, "dob": string|null (YYYY-MM-DD), "idNumber": string|null, "address": string|null, "gender": string|null, "fatherName": string|null }. ' +
  'No markdown, no explanation — raw JSON only.';

const MOCK_DATA = {
  name: 'Sample Name',
  dob: '1990-01-15',
  idNumber: '1234 5678 9012',
  address: 'No. 12, Anna Nagar, Chennai - 600040',
  gender: null,
  fatherName: null,
  source: 'mock',
};

export function validateImageDataUrl(image) {
  if (!image || typeof image !== 'string') {
    return { ok: false, status: 400, error: 'image field required (base64 data URL)' };
  }
  if (image.length > MAX_IMAGE_DATA_URL_CHARS) {
    return { ok: false, status: 413, error: 'image payload exceeds maximum allowed size' };
  }

  const match = image.match(/^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    return {
      ok: false,
      status: 400,
      error: 'image must be a valid base64 data URL (data:image/jpeg|png|webp;base64,...)',
    };
  }

  const mediaType = match[1].trim().toLowerCase();
  if (!ALLOWED_IMAGE_MIMES.has(mediaType)) {
    return {
      ok: false,
      status: 400,
      error: 'Unsupported image MIME type. Allowed types: image/jpeg, image/png, image/webp',
    };
  }

  const base64Data = match[2].replace(/\s+/g, '');
  if (!base64Data) {
    return { ok: false, status: 400, error: 'Empty base64 image payload' };
  }

  return { ok: true, mediaType, base64Data };
}

export function createExtractDocumentRouter({ getClaudeFn = getClaude } = {}) {
  const router = Router();

  router.post('/extract-document', async (req, res) => {
    const { image } = req.body || {};
    const validation = validateImageDataUrl(image);
    if (!validation.ok) {
      return res.status(validation.status).json({ error: validation.error });
    }

    const { mediaType, base64Data } = validation;

    const claude = getClaudeFn();
    if (!claude) {
      return res.json(MOCK_DATA);
    }

    try {
      const resp = await claude.messages.create({
        model: MODEL,
        max_tokens: 500,
        temperature: 0,
        system: SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: { type: 'base64', media_type: mediaType, data: base64Data },
              },
              {
                type: 'text',
                text: 'Extract all readable fields from this ID document and return JSON only.',
              },
            ],
          },
        ],
      });

      const raw = resp.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();

      const start = raw.indexOf('{');
      const end = raw.lastIndexOf('}');
      if (start === -1 || end === -1) throw new Error('no JSON in response');
      const parsed = JSON.parse(raw.slice(start, end + 1));
      return res.json({ ...parsed, source: 'claude' });
    } catch (err) {
      console.error('[extract-document] Claude error:', err.message || err);
      return res.json({ ...MOCK_DATA, source: 'mock_fallback', error: 'extraction_fallback' });
    }
  });

  return router;
}

export default createExtractDocumentRouter();
