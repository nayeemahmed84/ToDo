import { describe, expect, it } from 'vitest';
import {
  isTrustedGoogleUrl,
  isValidFirestoreDocId,
  isValidShareToken,
  safeJsonParse,
  sanitizeBackgroundImageUrl,
  sanitizeHttpUrl,
  sanitizeHttpsUrl,
  sanitizeImportedSettings,
  sanitizeRelativePath,
} from '../src/lib/security';
import { createZipBytes, readZipBytes } from '../src/lib/zipArchive';
import { normalizeShareFields } from '../src/lib/shareTarget';
import { markdownToEditorHtml } from '../src/lib/richNotes';

describe('security helpers', () => {
  it('validates Firestore doc IDs and share tokens strictly', () => {
    expect(isValidFirestoreDocId('abc-123_XYZ')).toBe(true);
    expect(isValidFirestoreDocId('../lists/other')).toBe(false);
    expect(isValidFirestoreDocId('id?key=evil')).toBe(false);
    expect(isValidFirestoreDocId('')).toBe(false);

    const validToken = 'a'.repeat(64);
    expect(isValidShareToken(validToken)).toBe(true);
    expect(isValidShareToken('short-token')).toBe(false);
    expect(isValidShareToken(`${'a'.repeat(32)}/evil`)).toBe(false);
  });

  it('rejects dangerous URL schemes and allows safe ones', () => {
    expect(sanitizeHttpUrl('https://example.com/path')).toBe('https://example.com/path');
    expect(sanitizeHttpUrl('http://example.com')).toBe('http://example.com/');
    expect(sanitizeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeHttpUrl('vbscript:msgbox(1)')).toBeNull();

    expect(sanitizeHttpsUrl('https://example.com')).toBe('https://example.com/');
    expect(sanitizeHttpsUrl('http://example.com')).toBeNull();
    expect(sanitizeHttpsUrl('http://localhost:8787', true)).toBe('http://localhost:8787/');
    expect(sanitizeHttpsUrl('http://localhost:8787', false)).toBeNull();
  });

  it('sanitizes CSS background image URLs', () => {
    const validPng = 'data:image/png;base64,iVBORw0KGgo=';
    expect(sanitizeBackgroundImageUrl(validPng)).toBe(validPng);
    expect(sanitizeBackgroundImageUrl('https://cdn.example.com/bg.webp')).toBe('https://cdn.example.com/bg.webp');
    expect(sanitizeBackgroundImageUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
    expect(sanitizeBackgroundImageUrl('data:text/html;base64,PHNjcmlwdD4=')).toBeNull();
    expect(sanitizeBackgroundImageUrl('javascript:alert(1)')).toBeNull();
  });

  it('restricts relative redirect paths to same-origin paths', () => {
    expect(sanitizeRelativePath('/tasks/myday')).toBe('/tasks/myday');
    expect(sanitizeRelativePath('//evil.example/phish')).toBe('/');
    expect(sanitizeRelativePath('https://evil.example/phish')).toBe('/');
    expect(sanitizeRelativePath('/\\evil.example')).toBe('/');
    expect(sanitizeRelativePath('javascript:alert(1)')).toBe('/');
  });

  it('strips prototype-pollution keys during JSON parsing', () => {
    const parsed = safeJsonParse<Record<string, unknown>>(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}},"ok":"yes"}'
    );
    expect(parsed.ok).toBe('yes');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(false);
  });

  it('allow-lists imported settings and drops tokens/unsafe URLs', () => {
    const clean = sanitizeImportedSettings({
      themeMode: 'dark',
      confirmBeforeDelete: true,
      icalFeedToken: 'stolen-or-injected-token',
      googleDriveConnected: true,
      evilInjectedKey: 'nope',
      smartThemes: {
        'my-day': {
          color: 'blue',
          background: 'custom',
          customBackgroundUrl: 'javascript:alert(1)',
        },
        __proto__: {
          color: 'red',
        },
      },
      customBackgrounds: [
        { id: 'ok-bg', url: 'https://cdn.example.com/bg.jpg' },
        { id: 'bad-bg', url: 'data:text/html;base64,PHNjcmlwdD4=' },
      ],
    });

    expect(clean.themeMode).toBe('dark');
    expect(clean.confirmBeforeDelete).toBe(true);
    expect('icalFeedToken' in clean).toBe(false);
    expect('googleDriveConnected' in clean).toBe(false);
    expect('evilInjectedKey' in clean).toBe(false);
    expect((clean.smartThemes as Record<string, Record<string, unknown>>)['my-day'].customBackgroundUrl).toBeUndefined();
    expect(clean.customBackgrounds).toEqual([
      { id: 'ok-bg', url: 'https://cdn.example.com/bg.jpg', path: null },
    ]);
  });

  it('validates trusted Google API URLs', () => {
    expect(isTrustedGoogleUrl('https://photospicker.google.com/session/123', ['google.com', 'photospicker.google.com'])).toBe(true);
    expect(isTrustedGoogleUrl('https://evil-google.com/session/123', ['google.com', 'photospicker.google.com'])).toBe(false);
    expect(isTrustedGoogleUrl('http://photospicker.google.com/session/123', ['google.com'])).toBe(false);
    expect(isTrustedGoogleUrl('https://lh3.googleusercontent.com/abc', ['googleusercontent.com', 'googleapis.com'])).toBe(true);
    expect(isTrustedGoogleUrl('https://attacker.example/steal', ['googleusercontent.com', 'googleapis.com'])).toBe(false);
  });

  it('rejects ZIP path traversal and duplicate entries', () => {
    const traversalZip = createZipBytes([
      { name: '../evil.txt', data: new TextEncoder().encode('nope') },
    ]);
    expect(() => readZipBytes(traversalZip)).toThrow(/unsafe entry path/i);

    const dupZip = createZipBytes([
      { name: 'backup.json', data: new TextEncoder().encode('{}') },
      { name: 'backup.json', data: new TextEncoder().encode('{"evil":true}') },
    ]);
    expect(() => readZipBytes(dupZip)).toThrow(/duplicate entry/i);
  });

  it('strips unsafe URLs in Web Share Target normalization', () => {
    const result = normalizeShareFields({
      title: 'Check this',
      url: 'javascript:alert(1)',
    });
    expect(result.url).toBeUndefined();
  });

  it('escapes HTML quotes and blocks javascript: links in richNotes markdownToEditorHtml', () => {
    const html = markdownToEditorHtml("[click](javascript:alert('x')) 'quoted' <script>alert(1)</script>");
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&#39;quoted&#39;');
  });
});
