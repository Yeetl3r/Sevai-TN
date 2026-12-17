/**
 * On-device Citizen Identity Vault encryption using the Web Crypto API.
 *
 * Uses PBKDF2-SHA256 key derivation with a fresh random 16-byte salt and
 * AES-256-GCM authenticated encryption with a fresh random 12-byte IV over
 * UTF-8 bytes so Tamil, English, and all Unicode characters round-trip
 * losslessly.
 */

const VAULT_KEY = 'sevai_vault';
const VAULT_META_KEY = 'sevai_vault_meta';
const LEGACY_PIN_SALT_KEY = 'sevai_pin_salt';
const DEVICE_KEY_STORAGE = 'sevai_vault_device_key';

export const VAULT_VERSION = 2;
export const PBKDF2_ITERATIONS = 100_000;
export const SALT_BYTE_LENGTH = 16;
export const IV_BYTE_LENGTH = 12;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const getCrypto = () => {
  const c = globalThis.crypto;
  if (!c || !c.subtle || typeof c.getRandomValues !== 'function') {
    throw new Error('Web Crypto API is unavailable in this environment');
  }
  return c;
};

const bytesToBase64 = (bytes) => {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    for (let j = 0; j < slice.length; j++) {
      binary += String.fromCharCode(slice[j]);
    }
  }
  return btoa(binary);
};

const base64ToBytes = (b64) => {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const deriveAesKey = async (passphrase, saltBytes, iterations = PBKDF2_ITERATIONS) => {
  const cryptoObj = getCrypto();
  const baseKey = await cryptoObj.subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );
  return cryptoObj.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
};

const getOrCreateDeviceKey = () => {
  if (typeof localStorage === 'undefined') {
    throw new Error('Passphrase is required when localStorage is unavailable');
  }
  let existing = localStorage.getItem(DEVICE_KEY_STORAGE);
  if (existing && existing.length >= 32) {
    return existing;
  }
  const randomBytes = new Uint8Array(32);
  getCrypto().getRandomValues(randomBytes);
  existing = bytesToBase64(randomBytes);
  localStorage.setItem(DEVICE_KEY_STORAGE, existing);
  return existing;
};

const resolvePassphrase = (pin) => {
  if (pin !== undefined && pin !== null) {
    const normalized = String(pin);
    if (!normalized) {
      throw new Error('Vault passphrase must be non-empty');
    }
    return normalized;
  }
  return getOrCreateDeviceKey();
};

export const encryptVault = async (data, pin) => {
  if (typeof pin !== 'string' || pin.length === 0) {
    throw new Error('A non-empty PIN or passphrase is required to encrypt the vault');
  }
  const cryptoObj = getCrypto();
  const salt = new Uint8Array(SALT_BYTE_LENGTH);
  const iv = new Uint8Array(IV_BYTE_LENGTH);
  cryptoObj.getRandomValues(salt);
  cryptoObj.getRandomValues(iv);

  const key = await deriveAesKey(pin, salt, PBKDF2_ITERATIONS);
  const plaintextBytes = encoder.encode(JSON.stringify(data));
  const cipherBuffer = await cryptoObj.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintextBytes,
  );

  return JSON.stringify({
    v: VAULT_VERSION,
    alg: 'AES-GCM',
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuffer)),
  });
};

export const decryptVault = async (cipherPayload, pin) => {
  if (!cipherPayload || typeof cipherPayload !== 'string') return null;
  if (typeof pin !== 'string' || pin.length === 0) return null;

  try {
    const envelope = JSON.parse(cipherPayload);
    if (
      !envelope ||
      envelope.v !== VAULT_VERSION ||
      envelope.alg !== 'AES-GCM' ||
      typeof envelope.salt !== 'string' ||
      typeof envelope.iv !== 'string' ||
      typeof envelope.ct !== 'string'
    ) {
      return null;
    }

    const salt = base64ToBytes(envelope.salt);
    const iv = base64ToBytes(envelope.iv);
    const ciphertext = base64ToBytes(envelope.ct);
    const iterations = Number.isInteger(envelope.iterations) && envelope.iterations >= 10_000
      ? envelope.iterations
      : PBKDF2_ITERATIONS;

    if (salt.length !== SALT_BYTE_LENGTH || iv.length !== IV_BYTE_LENGTH || ciphertext.length === 0) {
      return null;
    }

    const key = await deriveAesKey(pin, salt, iterations);
    const plainBuffer = await getCrypto().subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext,
    );
    const json = decoder.decode(plainBuffer);
    return JSON.parse(json);
  } catch (e) {
    console.warn('Vault decrypt failed', e);
    return null;
  }
};

export const saveVault = async (vault, pin) => {
  const passphrase = resolvePassphrase(pin);
  const cipher = await encryptVault(vault, passphrase);
  localStorage.setItem(VAULT_KEY, cipher);
  localStorage.setItem(VAULT_META_KEY, `v${VAULT_VERSION}`);
  return true;
};

export const loadVault = async (pin) => {
  const cipher = localStorage.getItem(VAULT_KEY);
  if (!cipher) return null;
  const passphrase = pin !== undefined && pin !== null
    ? String(pin)
    : localStorage.getItem(DEVICE_KEY_STORAGE);
  if (!passphrase) return null;
  return decryptVault(cipher, passphrase);
};

export const clearVault = () => {
  localStorage.removeItem(VAULT_KEY);
  localStorage.removeItem(VAULT_META_KEY);
  localStorage.removeItem(LEGACY_PIN_SALT_KEY);
  localStorage.removeItem(DEVICE_KEY_STORAGE);
};

export const vaultExists = () => typeof localStorage !== 'undefined' && !!localStorage.getItem(VAULT_KEY);

// v3 profile. `district` is gone — with 36 states a district list is unusable,
// and no scheme in the corpus gates below state level. Every field below is
// justified by a measured count of schemes that gate on it; see
// data/profileSchema.js for the question flow and the counts.
export const EMPTY_VAULT = {
  name: '',

  // base — asked of everyone
  state: null,                    // replaces district; decides the candidate pool
  age: null,
  gender: null,
  caste: null,
  ration_card: null,              // primary poverty signal, replaces annual_income
  occupation: null,
  disability: null,               // 'none' | 'under40' | 'over40' | 'unknown'

  // student branch — the 1,139-scheme education block
  student_level: null,            // class_1_8 … phd
  last_exam_pct: null,
  institution_type: null,         // government | aided | private

  // farmer branch
  land_tenure: null,              // owner | tenant | sharecropper | landless
  land_acres: null,
  livestock: null,

  // worker branch
  welfare_board_registered: null,

  // women branch
  maternity: null,                // pregnant | lactating | neither
  marital_status: null,

  // senior / household
  drawing_pension: null,
  housing_status: null,

  // optional refinement — never required, since citizens rarely know it
  annual_income: null,

  aadhaar_last4: '',
  languages_preferred: ['ta'],
  onboarding_complete: false,
};
