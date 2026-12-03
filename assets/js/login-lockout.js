// ============================================================================
// KRONOS LEDGER — assets/js/login-lockout.js
// Client-Side Failed Login Lockout / Rate Limit Engine (Zero-Build Vanilla JS)
// ============================================================================

export const LOGIN_LOCKOUT_STORAGE_KEY = 'kronos_login_lockout_v1';

export const DEFAULT_LOCKOUT_CONFIG = Object.freeze({
  maxAttempts: 5,
  baseLockoutMs: 60 * 1000, // 1 menit untuk lockout pertama
  maxLockoutMs: 15 * 60 * 1000, // Maksimal 15 menit (progressive backoff)
  attemptWindowMs: 15 * 60 * 1000, // Reset counter usang setelah 15 menit
  maxTrackedIdentifiers: 50
});

// Fallback in-memory saat localStorage diblokir/tidak tersedia (mis. Private Mode)
let memoryLockoutStore = {};

function resolveStorage(customStorage) {
  if (customStorage !== undefined) return customStorage;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore restricted storage access
  }
  return null;
}

function resolveConfig(overrides = {}) {
  const maxAttempts = Math.max(
    1,
    Number(overrides.maxAttempts ?? DEFAULT_LOCKOUT_CONFIG.maxAttempts) || DEFAULT_LOCKOUT_CONFIG.maxAttempts
  );
  const baseLockoutMs = Math.max(
    1000,
    Number(overrides.baseLockoutMs ?? DEFAULT_LOCKOUT_CONFIG.baseLockoutMs) || DEFAULT_LOCKOUT_CONFIG.baseLockoutMs
  );
  const maxLockoutMs = Math.max(
    baseLockoutMs,
    Number(overrides.maxLockoutMs ?? DEFAULT_LOCKOUT_CONFIG.maxLockoutMs) || DEFAULT_LOCKOUT_CONFIG.maxLockoutMs
  );
  const attemptWindowMs = Math.max(
    baseLockoutMs,
    Number(overrides.attemptWindowMs ?? DEFAULT_LOCKOUT_CONFIG.attemptWindowMs) || DEFAULT_LOCKOUT_CONFIG.attemptWindowMs
  );
  const maxTrackedIdentifiers = Math.max(
    5,
    Number(overrides.maxTrackedIdentifiers ?? DEFAULT_LOCKOUT_CONFIG.maxTrackedIdentifiers) ||
      DEFAULT_LOCKOUT_CONFIG.maxTrackedIdentifiers
  );

  return {
    maxAttempts,
    baseLockoutMs,
    maxLockoutMs,
    attemptWindowMs,
    maxTrackedIdentifiers
  };
}

export function normalizeLoginIdentifier(identifier) {
  return String(identifier ?? '').trim().toLowerCase();
}

function sanitizeRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const attempts = Math.max(0, Math.floor(Number(raw.attempts) || 0));
  const lockedUntil = Math.max(0, Math.floor(Number(raw.lockedUntil) || 0));
  const lockoutCount = Math.max(0, Math.floor(Number(raw.lockoutCount) || 0));
  const lastFailedAt = Math.max(0, Math.floor(Number(raw.lastFailedAt) || 0));
  return { attempts, lockedUntil, lockoutCount, lastFailedAt };
}

function readLockoutStore(storage) {
  const target = resolveStorage(storage);
  if (target) {
    try {
      const raw = target.getItem(LOGIN_LOCKOUT_STORAGE_KEY);
      if (!raw) {
        if (storage === undefined) memoryLockoutStore = {};
        return {};
      }
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const cleaned = {};
        for (const [key, val] of Object.entries(parsed)) {
          const rec = sanitizeRecord(val);
          if (rec) cleaned[key] = rec;
        }
        if (storage === undefined) memoryLockoutStore = { ...cleaned };
        return cleaned;
      }
    } catch {
      // Fallback ke in-memory jika localStorage diblokir atau JSON rusak
    }
  }
  return { ...memoryLockoutStore };
}

function pruneStore(store, now, config) {
  const entries = Object.entries(store).filter(([, rec]) => {
    if (!rec) return false;
    if (rec.lockedUntil > now) return true;
    if (rec.lastFailedAt > 0 && now - rec.lastFailedAt <= config.attemptWindowMs) {
      return rec.attempts > 0 || rec.lockoutCount > 0;
    }
    return false;
  });

  if (entries.length > config.maxTrackedIdentifiers) {
    entries.sort((a, b) => (b[1].lastFailedAt || 0) - (a[1].lastFailedAt || 0));
    entries.length = config.maxTrackedIdentifiers;
  }

  return Object.fromEntries(entries);
}

function writeLockoutStore(store, now, config, storage) {
  const pruned = pruneStore(store, now, config);
  if (storage === undefined) {
    memoryLockoutStore = { ...pruned };
  }

  const target = resolveStorage(storage);
  if (!target) {
    if (storage !== undefined) memoryLockoutStore = { ...pruned };
    return false;
  }

  try {
    if (Object.keys(pruned).length === 0) {
      target.removeItem(LOGIN_LOCKOUT_STORAGE_KEY);
    } else {
      target.setItem(LOGIN_LOCKOUT_STORAGE_KEY, JSON.stringify(pruned));
    }
    return true;
  } catch {
    // Tetap aman menggunakan in-memory fallback jika write ke storage ditolak
    memoryLockoutStore = { ...pruned };
    return false;
  }
}

export function formatLockoutDuration(remainingMs) {
  const totalSeconds = Math.max(1, Math.ceil(Number(remainingMs || 0) / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds} detik`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes} menit ${seconds} detik` : `${minutes} menit`;
}

export function getLoginLockoutStatus(identifier, options = {}) {
  const config = resolveConfig(options);
  const now = Number(options.now ?? Date.now());
  const normalized = normalizeLoginIdentifier(identifier);

  const emptyStatus = {
    identifier: normalized,
    locked: false,
    attempts: 0,
    maxAttempts: config.maxAttempts,
    remainingAttempts: config.maxAttempts,
    lockedUntil: 0,
    remainingMs: 0,
    remainingSeconds: 0,
    lockoutCount: 0
  };

  if (!normalized) return emptyStatus;

  const store = readLockoutStore(options.storage);
  const record = store[normalized];
  if (!record) return emptyStatus;

  // Masih dalam masa lockout aktif
  if (record.lockedUntil > now) {
    const remainingMs = record.lockedUntil - now;
    return {
      identifier: normalized,
      locked: true,
      attempts: record.attempts,
      maxAttempts: config.maxAttempts,
      remainingAttempts: 0,
      lockedUntil: record.lockedUntil,
      remainingMs,
      remainingSeconds: Math.ceil(remainingMs / 1000),
      lockoutCount: record.lockoutCount
    };
  }

  // Record sudah melewati jendela waktu usang -> bersihkan
  if (record.lastFailedAt > 0 && now - record.lastFailedAt > config.attemptWindowMs) {
    delete store[normalized];
    writeLockoutStore(store, now, config, options.storage);
    return emptyStatus;
  }

  // Masa lockout baru saja berakhir -> reset attempts untuk siklus baru, pertahankan lockoutCount dalam jendela
  if (record.lockedUntil > 0 && record.lockedUntil <= now) {
    store[normalized] = {
      attempts: 0,
      lockedUntil: 0,
      lockoutCount: record.lockoutCount,
      lastFailedAt: record.lastFailedAt
    };
    writeLockoutStore(store, now, config, options.storage);
    return {
      ...emptyStatus,
      lockoutCount: record.lockoutCount
    };
  }

  const attempts = Math.min(record.attempts, config.maxAttempts);
  return {
    identifier: normalized,
    locked: false,
    attempts,
    maxAttempts: config.maxAttempts,
    remainingAttempts: Math.max(0, config.maxAttempts - attempts),
    lockedUntil: 0,
    remainingMs: 0,
    remainingSeconds: 0,
    lockoutCount: record.lockoutCount
  };
}

export function recordFailedLoginAttempt(identifier, options = {}) {
  const config = resolveConfig(options);
  const now = Number(options.now ?? Date.now());
  const normalized = normalizeLoginIdentifier(identifier);

  if (!normalized) {
    return getLoginLockoutStatus('', options);
  }

  const currentStatus = getLoginLockoutStatus(normalized, options);
  if (currentStatus.locked) {
    return currentStatus;
  }

  const store = readLockoutStore(options.storage);
  const prev = store[normalized] || {
    attempts: 0,
    lockedUntil: 0,
    lockoutCount: currentStatus.lockoutCount || 0,
    lastFailedAt: 0
  };

  const nextAttempts = currentStatus.attempts + 1;
  let nextLockoutCount = prev.lockoutCount || 0;
  let nextLockedUntil = 0;

  if (nextAttempts >= config.maxAttempts) {
    nextLockoutCount += 1;
    const backoffFactor = Math.pow(2, nextLockoutCount - 1);
    const durationMs = Math.min(config.baseLockoutMs * backoffFactor, config.maxLockoutMs);
    nextLockedUntil = now + durationMs;
  }

  store[normalized] = {
    attempts: nextAttempts,
    lockedUntil: nextLockedUntil,
    lockoutCount: nextLockoutCount,
    lastFailedAt: now
  };

  writeLockoutStore(store, now, config, options.storage);
  return getLoginLockoutStatus(normalized, options);
}

export function resetLoginLockout(identifier, options = {}) {
  const config = resolveConfig(options);
  const now = Number(options.now ?? Date.now());
  const normalized = normalizeLoginIdentifier(identifier);
  if (!normalized) return;

  const store = readLockoutStore(options.storage);
  if (Object.prototype.hasOwnProperty.call(store, normalized)) {
    delete store[normalized];
    writeLockoutStore(store, now, config, options.storage);
  }
}

export function clearAllLoginLockouts(options = {}) {
  memoryLockoutStore = {};
  const target = resolveStorage(options.storage);
  if (!target) return;
  try {
    target.removeItem(LOGIN_LOCKOUT_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function createLockoutError(status) {
  const waitText = formatLockoutDuration(status?.remainingMs || 0);
  const err = new Error(
    `Terlalu banyak percobaan login gagal. Coba lagi dalam ${waitText}.`
  );
  err.code = 'LOGIN_LOCKED';
  err.status = 429;
  err.lockout = status;
  return err;
}

export function isRetryableNetworkAuthError(error) {
  if (!error) return false;
  const name = String(error.name || '');
  const msg = String(error.message || '').toLowerCase();
  if (name === 'AuthRetryableFetchError') return true;
  if (error.status === 0) return true;
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed')
  );
}

/**
 * Menghasilkan pesan error login yang aman tanpa membocorkan apakah email terdaftar
 * atau hanya password yang salah.
 */
export function sanitizeLoginErrorMessage(error, lockoutStatus = null) {
  if (error?.code === 'LOGIN_LOCKED' && error?.message) {
    return error.message;
  }

  if (isRetryableNetworkAuthError(error)) {
    return 'Tidak dapat terhubung ke server autentikasi. Periksa koneksi internet Anda lalu coba lagi.';
  }

  const rawMsg = String(error?.message || '').toLowerCase();
  if (
    error?.status === 429 ||
    rawMsg.includes('rate limit') ||
    rawMsg.includes('too many requests')
  ) {
    if (lockoutStatus?.locked) {
      return createLockoutError(lockoutStatus).message;
    }
    return 'Terlalu banyak percobaan login. Silakan tunggu beberapa saat lalu coba lagi.';
  }

  if (lockoutStatus?.locked) {
    return createLockoutError(lockoutStatus).message;
  }

  if (lockoutStatus && lockoutStatus.remainingAttempts > 0) {
    return `Email atau password tidak valid. Sisa percobaan sebelum dikunci sementara: ${lockoutStatus.remainingAttempts} kali.`;
  }

  return 'Email atau password tidak valid. Periksa kembali kredensial Anda.';
}
