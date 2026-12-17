// Delegated Sahayak session helpers (cryptographically generated PIN + 1-hour expiry)
// plus 3 demonstration beneficiary profiles and audit logging in localStorage.

export const SAHAYAK_SESSION_TTL_MS = 60 * 60 * 1000; // 1 hour (3,600,000 ms)
const SESSION_KEY = 'sevai_sahayak_session';
const AUDIT_KEY = 'sevai_audit_log';

/**
 * Generate a cryptographically random numeric PIN of length 4..6 using
 * Web Crypto getRandomValues with rejection sampling to eliminate modulo bias.
 */
export const generateSahayakPin = (length = 6) => {
  if (!Number.isInteger(length) || length < 4 || length > 6) {
    throw new RangeError('Sahayak PIN length must be an integer between 4 and 6');
  }
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    throw new Error('Secure random generator unavailable');
  }

  const maxUnbiased = Math.floor(0x100000000 / 10) * 10;
  const buf = new Uint32Array(1);
  let pin = '';
  while (pin.length < length) {
    cryptoObj.getRandomValues(buf);
    if (buf[0] < maxUnbiased) {
      pin += String(buf[0] % 10);
    }
  }
  return pin;
};

const constantTimeEqual = (a, b) => {
  const sa = String(a);
  const sb = String(b);
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
};

export const createSahayakSession = ({
  now = Date.now(),
  ttlMs = SAHAYAK_SESSION_TTL_MS,
  pinLength = 6,
} = {}) => ({
  pin: generateSahayakPin(pinLength),
  createdAt: now,
  expiresAt: now + ttlMs,
  unlocked: false,
  unlockedAt: null,
  beneficiaryId: null,
});

export const isSessionExpired = (session, now = Date.now()) => {
  if (!session || typeof session.expiresAt !== 'number') return true;
  return now >= session.expiresAt;
};

export const getSessionRemainingMs = (session, now = Date.now()) => {
  if (!session || typeof session.expiresAt !== 'number') return 0;
  return Math.max(0, session.expiresAt - now);
};

export const verifySahayakPin = (session, enteredPin, now = Date.now()) => {
  if (isSessionExpired(session, now)) {
    return { ok: false, reason: 'expired' };
  }
  const candidate = String(enteredPin || '').trim();
  if (!candidate || !constantTimeEqual(candidate, session.pin)) {
    return { ok: false, reason: 'invalid_pin' };
  }
  return {
    ok: true,
    session: {
      ...session,
      unlocked: true,
      unlockedAt: now,
    },
  };
};

export const saveSahayakSession = (session) => {
  if (typeof sessionStorage === 'undefined') return;
  if (!session) {
    sessionStorage.removeItem(SESSION_KEY);
    return;
  }
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
};

export const clearSahayakSession = () => {
  if (typeof sessionStorage === 'undefined') return;
  sessionStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem('sevai_sahayak_beneficiary');
};

export const loadSahayakSession = (now = Date.now()) => {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (isSessionExpired(parsed, now)) {
      clearSahayakSession();
      return null;
    }
    return parsed;
  } catch {
    clearSahayakSession();
    return null;
  }
};

export const BENEFICIARIES = {
  '100100': {
    id: '100100',
    name: 'Muthulakshmi Pandian',
    age: 34,
    gender: 'female',
    caste: 'OBC',
    occupation: 'homemaker',
    annual_income: 65000,
    state: 'Tamil Nadu',
    district: 'madurai',
    taluk: 'Madurai South',
    land_acres: 0,
    ration_card_number: 'TNMDU000100100',
    aadhaar_last4: '1234',
  },
  '200200': {
    id: '200200',
    name: 'Rajan Velusamy',
    age: 52,
    gender: 'male',
    caste: 'SC',
    occupation: 'farmer',
    annual_income: 120000,
    state: 'Tamil Nadu',
    district: 'thanjavur',
    taluk: 'Kumbakonam',
    land_acres: 1.5,
    ration_card_number: 'TNTNJ000200200',
    aadhaar_last4: '5678',
  },
  '300300': {
    id: '300300',
    name: 'Kavitha Selvan',
    age: 19,
    gender: 'female',
    caste: 'SC',
    occupation: 'student',
    annual_income: 90000,
    state: 'Tamil Nadu',
    district: 'coimbatore',
    taluk: 'Pollachi',
    land_acres: 0,
    ration_card_number: 'TNCBE000300300',
    aadhaar_last4: '9012',
  },
};

export const getAuditLog = () => {
  if (typeof localStorage === 'undefined') return [];
  try {
    return JSON.parse(localStorage.getItem(AUDIT_KEY) || '[]');
  } catch {
    return [];
  }
};

export const appendAudit = (entry) => {
  if (typeof localStorage === 'undefined') return;
  const log = getAuditLog();
  log.unshift({ timestamp: Date.now(), ...entry });
  localStorage.setItem(AUDIT_KEY, JSON.stringify(log.slice(0, 100)));
};

export const clearAudit = () => {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(AUDIT_KEY);
};
