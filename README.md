# Sevai-TN (Sevai-Scout)

[![CI](https://github.com/Yeetl3r/Sevai-TN/actions/workflows/ci.yml/badge.svg)](https://github.com/Yeetl3r/Sevai-TN/actions/workflows/ci.yml)

> Government welfare scheme discovery and application assistance for rural Tamil Nadu, designed to extend to feature-phone channels with local profile encryption and PIN-scoped delegated sessions.

**2nd place, Nanohack 2K26, SIMATS.**

![Sevai-TN](docs/screenshots/hero.png)

## The problem

State and central governments in India run several hundred welfare schemes at any given time: agricultural input subsidies, maternity benefits, education stipends, housing grants, crop insurance, and pension top-ups. Each is written for a specific population. Most never reach that population.

The failure is not eligibility. It is discovery. A rural claimant typically learns a scheme exists through word of mouth, often after the application window has closed. They cannot look one up, because every official discovery channel (the state portal, the department website, the scheme PDF) assumes four things at once: a smartphone, a data connection, a supported language, and the literacy to read a government form. The people with the strongest claim on these schemes are precisely the people least likely to have all four.

The second failure is delegation. In practice, people who cannot complete an application hand their documents and their identity to whoever can operate the form: a relative with a smartphone, a village-level worker, an NGO volunteer, or sometimes a paid intermediary. This is universal and entirely undocumented. The citizen has no record of what was done on their behalf and no way to revoke access once given. Most systems pretend this does not happen, which leaves it unprotected.

Sevai-TN addresses both. It inverts discovery: rather than asking the citizen to search, it evaluates what it knows about them and returns what they qualify for. And it makes delegation explicit, scoped, and time-bounded rather than leaving it informal.

## Approach

**Meet the user on the channel they already own.** One eligibility engine sits behind four planned transports: SMS on a feature phone, WhatsApp, Telegram, and the web. A button phone with no data plan is designed as a first-class client rather than a degraded fallback, because for many target citizens it is the only client.

**Ask once, match against everything.** The citizen supplies their profile once into an encrypted on-device vault. The eligibility engine evaluates that profile locally against the sharded scheme catalogue and returns every scheme they qualify for, each with a direct application path. The citizen never reads a scheme document to determine whether it applies to them.

**Cross-scheme chaining.** Qualifying for one scheme is frequently predictive of qualifying for others; for example, a landholding that triggers an input subsidy often also triggers crop insurance eligibility. After an application, the engine surfaces adjacent schemes that the newly confirmed attributes unlock.

**Regional languages with speech throughout.** The interface runs in Tamil and English and every screen can be read aloud through speech synthesis (ElevenLabs neural TTS when configured, with browser Web Speech API fallback). Voice input is captured for fields where typing is a barrier.

### Sahayak Mode: scoped delegated access

The design turns on explicit delegation. A citizen who cannot complete an application alone issues a cryptographically random session PIN (generated via `crypto.getRandomValues`) and shares it with someone they trust. That PIN opens a delegated session lasting one hour (`3,600,000 ms`), during which the helper can browse eligible schemes and start applications on the beneficiary's behalf. When the one-hour timer expires, the session automatically locks out and clears delegated state without any action from the citizen.

Three properties make this different from handing over an unlocked phone:

| Property | Why it matters |
|---|---|
| Time-bounded | Access ends automatically after one hour with auto-lockout. The citizen does not have to remember to revoke it. |
| Scoped | The helper can search and start applications for one beneficiary. They cannot alter the identity vault or issue further PINs. |
| Audited | Every action taken under a delegated session (including unlocks, beneficiary loads, applications, and session expirations) is written to an audit log the citizen can review. |

Assisted access happens regardless of what software permits. Making it a first-class, constrained feature is safer than forcing citizens to route around the system.

**Privacy and data boundary.** Citizen profile data is encrypted locally in browser storage using the Web Crypto API (`PBKDF2-SHA256` with a random 16-byte salt and `AES-GCM-256` with a random 12-byte IV over UTF-8 bytes), and eligibility matching runs entirely on the client. Optional AI-assisted endpoints transmit only the data needed for that action when an `ANTHROPIC_API_KEY` is configured: document-scan OCR (`POST /api/extract-document`) sends uploaded JPEG/PNG/WEBP document images to the configured Anthropic Vision API, voice intent extraction (`POST /api/extract-intent`) sends spoken transcripts, and scheme summarization (`POST /api/summarize-scheme`) sends public scheme text. When no API key is set, the backend runs in local fallback mode without external API calls.

## Features

| Capability | How it works |
|---|---|
| Scheme matching | Rule-based eligibility engine evaluates a citizen profile locally against the sharded scheme catalogue |
| Conversational onboarding | Chat-style Tamil/English flow collects the profile in roughly 90 seconds |
| Cross-scheme chaining | Confirmed attributes from one application surface adjacent eligible schemes |
| Sahayak Mode | Cryptographically random PIN, one-hour expiry with auto-lockout, and audited delegated sessions |
| Multilingual interface | Tamil and English interface copy with live switching; scheme titles remain as published |
| Text to speech | Optional ElevenLabs multilingual TTS (`/api/tts`) with automatic Web Speech API fallback |
| Identity vault | Local browser vault encrypted with Web Crypto API (`PBKDF2-SHA256` + `AES-GCM-256`, UTF-8 safe for Tamil) |
| Optional document OCR | Camera/upload ID extraction via Anthropic Vision API (`image/jpeg`, `image/png`, `image/webp` only) with local mock fallback |
| Application tracking | Status timeline per application, with a remediation path for rejections |

## Screenshots

### Conversational onboarding

![Conversational onboarding](docs/screenshots/onboarding.png)

The profile is collected as a chat in Tamil, one question at a time, with tappable answers rather than typed input. Core questions (state, age, occupation, ration card, caste, gender, and branch-specific follow-ups) give the eligibility engine everything it needs.

### Matched scheme feed

![Scheme feed](docs/screenshots/feed-ta.png)

The result for a 41-60 farmer in Thanjavur with SC status and income under ₹1 lakh: 147 matched schemes surfaced automatically. The citizen searched for nothing because the engine evaluated the profile against the catalogue locally.

### Live language switching

![English feed](docs/screenshots/feed-en.png)

The same screen after tapping the EN pill. Interface copy, headings, and navigation switch language in place, with no reload and no loss of state. Scheme titles themselves come from the catalogue and remain in English (see Limitations).

### Sahayak Mode: delegated access

![Sahayak PIN entry](docs/screenshots/sahayak-mode.png)

The citizen issues a freshly generated random 6-digit PIN (`crypto.getRandomValues`) that unlocks a one-hour delegated session with a live countdown and automatic lockout on expiry.

### Delegated session, scoped to one beneficiary

![Beneficiary code entry](docs/screenshots/sahayak-session.png)

Inside a Sahayak session the helper loads one beneficiary by code. Every action taken during the session is written to an audit log the citizen can review, and the session expires automatically after one hour.

### Application tracking

![Applications](docs/screenshots/applications.png)

Submitted applications carry a status timeline. Where an application is rejected, the timeline shows the remediation path rather than a dead end.

## Architecture

```
Feature phone (SMS) -+
WhatsApp ------------+
Telegram ------------+--> channel adapters --> client eligibility engine --> sharded scheme catalogue
Web client ----------+       (designed)                  |
                                                         v
                                            matched schemes + apply paths
                                                         |
      +--------------------------------------------------+
      v                                                  v
Citizen Identity Vault                            Sahayak session
(Web Crypto AES-GCM-256, local)           (random PIN · 1 hour · auto-lockout)

Optional Backend Proxy (Express, CORS allowlist + per-IP rate limiting):
  - POST /api/summarize-scheme  -> Anthropic Claude API (local fallback if unconfigured)
  - POST /api/extract-intent    -> Anthropic Claude API (local fallback if unconfigured)
  - POST /api/extract-document  -> Anthropic Vision API for uploaded ID images (local fallback if unconfigured)
  - POST /api/tts               -> ElevenLabs TTS API (503 -> browser Web Speech fallback)
```

Eligibility matching and the encrypted citizen vault run client-side. The Express backend is stateless, enforces an allowlisted CORS policy (`ALLOWED_ORIGINS`) and per-IP rate limits on paid API routes, and only contacts external APIs when API keys are configured.

## Tech stack

| Layer | Technology | Why |
|---|---|---|
| Client | React 18, Vite | Fast iteration and lightweight offline-capable static bundles |
| Styling | TailwindCSS, Framer Motion | Motion carries meaning for low-literacy users that text cannot |
| Crypto | Web Crypto API (`PBKDF2-SHA256` + `AES-GCM-256`) | Standard browser cryptography with random salt/IV and lossless UTF-8 Tamil support |
| Server | Node.js, Express | Stateless proxy with CORS allowlist, per-IP rate limiting, and MIME/size validation |
| Language & Vision | Anthropic Claude API (optional) | Scheme summaries, voice intent parsing, and optional ID document OCR |
| Speech | ElevenLabs TTS (optional) + Web Speech API | Neural Tamil/English playback with zero-cost browser fallback |

## Getting started

### Prerequisites

- Node.js 18 or later
- Optional: an `ANTHROPIC_API_KEY` (without it, the server runs in local fallback mode so the full demo works offline)

### Installation

```bash
git clone https://github.com/Yeetl3r/Sevai-TN.git
cd Sevai-TN
npm run install:all        # root, client and server dependencies
```

### Configuration

```bash
cp .env.example server/.env
```

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | No | *(fallback mode)* | Enables live Claude scheme summaries, intent parsing, and document-scan OCR |
| `ELEVENLABS_API_KEY` | No | *(Web Speech fallback)* | Enables neural multilingual TTS via `/api/tts` |
| `ELEVENLABS_VOICE_ID` | No | `XrExE9yKIg1WjnnlVkGX` | ElevenLabs voice ID for Tamil and English playback |
| `ALLOWED_ORIGINS` | No | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated CORS origin allowlist |
| `PORT` | No | `5000` | Express server port |

### Running

```bash
npm run dev                # client and server concurrently
```

Client at `http://localhost:5173`, server at `http://localhost:5000`.

### Tests

```bash
cd server && npm test
cd ../client && npm run build
```

## Project structure

```
Sevai-TN/
├── client/
│   ├── public/data/        # Sharded state and central welfare scheme JSON files
│   ├── src/components/     # SahayakMode, onboarding, scheme feed, document scanner, timeline
│   ├── src/data/           # strings.js (regional copy) and profileSchema.js
│   └── src/utils/          # vaultEncryption.js (Web Crypto), sahayakMock.js, eligibilityEngine.js
├── server/
│   ├── middleware/         # claudeClient.js, rateLimit.js
│   ├── routes/             # extractDocument.js, intentExtraction.js, schemeSummarizer.js, tts.js
│   ├── scraper/            # Offline data ingestion and normalization scripts
│   └── tests/              # Node unit tests for crypto, Sahayak expiry, MIME, LRU cache, rate limiting
```

## What is built and what is designed

This is a hackathon MVP and the boundary is explicit:

| Area | Status |
|---|---|
| Eligibility engine, scheme matching, cross-scheme chaining | Built |
| Sahayak Mode (random PIN, 1-hour expiry + auto-lockout, audit log) | Built (client-side session; production needs server-backed revocation) |
| Multilingual interface and text to speech | Built |
| Identity vault with Web Crypto AES-GCM-256 local encryption | Built |
| Optional document-scan OCR via Anthropic Vision API | Built (with local mock fallback when no key is set) |
| Web client and conversational onboarding | Built |
| SMS, WhatsApp, and Telegram adapters | Designed, not implemented |
| Submission to government portals | Mocked (no official API integration exists) |

Multi-channel reach is central to the concept and the first thing a production deployment would add. It is specified here, not shipped.

## Limitations

- The scheme catalogue is a static sharded snapshot, not a live feed from state departments. No official API exists to consume.
- Sahayak sessions are enforced client-side with a one-hour timer and random PIN; multi-device production deployments need server-issued tokens and remote revocation.
- Document-scan OCR transmits uploaded ID images to the configured Anthropic Vision API when `ANTHROPIC_API_KEY` is set; deployments requiring zero external image transit should keep the key unset or substitute a self-hosted OCR engine.
- Scheme titles and body text come from the catalogue in English; only the interface chrome is translated. A fully Tamil-first experience needs the catalogue translated as well.
- No accessibility audit has been carried out with the intended rural user population.

## Roadmap

- SMS adapter against a real gateway as the highest-value channel
- Automated scheme catalogue refreshes from official department publications
- Server-backed cryptographic session issuance and revocation for Sahayak Mode
- Field testing with village-level workers to validate the delegation model

## Team

Built at Nanohack 2K26, SIMATS, by **V Varadharajan** (lead), **Abishek VPT**, **L Prashanth**, and **Mridah Shivakumar**.
