/**
 * Shared client-side security helpers for URL validation, identifier validation,
 * and untrusted data sanitization.
 */

const SAFE_DOC_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const SAFE_SHARE_TOKEN_RE = /^[a-zA-Z0-9_-]{32,128}$/;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif|bmp);base64,[A-Za-z0-9+/=]+$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isValidFirestoreDocId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_DOC_ID_RE.test(value);
}

export function isValidShareToken(value: unknown): value is string {
  return typeof value === 'string' && SAFE_SHARE_TOKEN_RE.test(value);
}

/**
 * Allows only absolute http:// or https:// URLs. Returns normalized href or null.
 */
export function sanitizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Allows only https:// URLs (or http://localhost for local development).
 */
export function sanitizeHttpsUrl(raw: unknown, allowLocalhost = false): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.href;
    }
    if (
      allowLocalhost &&
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Validates that a URL is safe for background image rendering in CSS `url(...)`.
 * Permits raster base64 data URIs or https:// URLs only.
 */
export function sanitizeBackgroundImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 450_000) return null;
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) {
    return trimmed;
  }
  return sanitizeHttpsUrl(trimmed);
}

/**
 * Validates that a URL is a same-origin relative path (e.g. `/?action=...`).
 */
export function sanitizeRelativePath(raw: unknown, fallback = '/'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return fallback;
  }
  return trimmed;
}

/**
 * Parses JSON while stripping prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
 */
export function safeJsonParse<T = unknown>(text: string): T {
  return JSON.parse(text, (key, value) => {
    if (FORBIDDEN_KEYS.has(key)) {
      return undefined;
    }
    return value;
  }) as T;
}

const VALID_THEME_MODES = new Set(['light', 'dark', 'glass-light', 'glass-dark', 'system']);

/**
 * Sanitizes imported backup settings with an explicit allow-list so untrusted backup
 * files cannot inject arbitrary keys, malicious URLs, or overwrite sensitive tokens.
 */
export function sanitizeImportedSettings(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  const boolKeys = [
    'confirmBeforeDelete',
    'addNewTasksOnTop',
    'moveStarredToTop',
    'playCompletionSound',
    'reminderNotifications',
    'themeModeExplicit',
    'smartImportant',
    'smartPlanned',
    'smartAll',
    'smartCompleted',
    'smartAssignedToMe',
    'autoHideEmptySmartLists',
    'showDueTodayInMyDay',
  ] as const;

  for (const key of boolKeys) {
    if (typeof src[key] === 'boolean') {
      out[key] = src[key];
    }
  }

  if (typeof src.themeMode === 'string' && VALID_THEME_MODES.has(src.themeMode)) {
    out.themeMode = src.themeMode;
  }

  const stringArrayKeys = ['mutedListIds', 'hiddenThemeColors', 'hiddenBackgrounds'] as const;
  for (const key of stringArrayKeys) {
    if (Array.isArray(src[key])) {
      out[key] = (src[key] as unknown[])
        .filter((v): v is string => typeof v === 'string' && v.length <= 128)
        .slice(0, 200);
    }
  }

  if (src.smartThemes && typeof src.smartThemes === 'object' && !Array.isArray(src.smartThemes)) {
    const cleanThemes: Record<string, { color?: string; background?: string; customBackgroundUrl?: string | null }> = {};
    for (const [k, v] of Object.entries(src.smartThemes as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k) || !v || typeof v !== 'object' || Array.isArray(v)) continue;
      if (k.length > 64) continue;
      const t = v as Record<string, unknown>;
      const entry: { color?: string; background?: string; customBackgroundUrl?: string | null } = {};
      if (typeof t.color === 'string' && t.color.length <= 40) entry.color = t.color;
      if (typeof t.background === 'string' && t.background.length <= 60) entry.background = t.background;
      if (t.customBackgroundUrl === null) {
        entry.customBackgroundUrl = null;
      } else if (typeof t.customBackgroundUrl === 'string') {
        const safeUrl = sanitizeBackgroundImageUrl(t.customBackgroundUrl);
        if (safeUrl) entry.customBackgroundUrl = safeUrl;
      }
      cleanThemes[k] = entry;
    }
    out.smartThemes = cleanThemes;
  }

  if (Array.isArray(src.customBackgrounds)) {
    out.customBackgrounds = (src.customBackgrounds as unknown[])
      .slice(0, 50)
      .map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        const bg = item as Record<string, unknown>;
        const safeUrl = sanitizeBackgroundImageUrl(bg.url);
        if (!safeUrl || typeof bg.id !== 'string' || bg.id.length > 128) return null;
        return {
          id: bg.id,
          url: safeUrl,
          path: typeof bg.path === 'string' && bg.path.length <= 500 ? bg.path : null,
        };
      })
      .filter((v): v is { id: string; url: string; path: string | null } => v !== null);
  }

  if (Array.isArray(src.listTemplates)) {
    out.listTemplates = src.listTemplates.slice(0, 100);
  }

  if (Array.isArray(src.savedFilters)) {
    out.savedFilters = src.savedFilters.slice(0, 100);
  }

  // Intentionally do NOT import `icalFeedToken` or `googleDriveConnected` from untrusted backups.
  return out;
}

/**
 * Validates that a Google API / Photos URL belongs to an expected HTTPS Google host
 * before opening it or attaching an Authorization Bearer token.
 */
export function isTrustedGoogleUrl(raw: string, allowedHostSuffixes: string[]): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return allowedHostSuffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}
