import { AVATAR_PALETTE, VALIDATION_LIMITS } from '../types/jamroom';

// Excludes confusing characters: 0, O, 1, I, L
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Generates a cryptographically strong 6-character uppercase room code.
 */
export function generateRoomCode(): string {
  const bytes = new Uint32Array(VALIDATION_LIMITS.ROOM_CODE_LENGTH);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 0xffffffff);
    }
  }

  let code = '';
  for (let i = 0; i < VALIDATION_LIMITS.ROOM_CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

/**
 * Normalizes user-entered room codes (strips spaces/dashes and uppercases).
 */
export function normalizeRoomCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, VALIDATION_LIMITS.ROOM_CODE_LENGTH);
}

/**
 * Formats a 6-character room code as "ABC · DEF" for easier verbal sharing.
 */
export function formatRoomCodeDisplay(code: string): string {
  const clean = normalizeRoomCode(code);
  if (clean.length <= 3) return clean;
  return `${clean.slice(0, 3)} ${clean.slice(3)}`;
}

/**
 * Builds a shareable invite link targeting the current origin with ?room=CODE.
 */
export function buildShareRoomUrl(code: string): string {
  const normalized = normalizeRoomCode(code);
  if (typeof window === 'undefined') return `?room=${normalized}`;
  const url = new URL(window.location.href);
  url.search = '';
  url.searchParams.set('room', normalized);
  return url.toString();
}

/**
 * Reads an initial ?room=CODE parameter from the browser URL if valid.
 */
export function readRoomCodeFromUrl(): string {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('room') ?? '';
  return normalizeRoomCode(raw);
}

/**
 * Updates the browser URL query parameter without reloading the page.
 */
export function syncRoomCodeToUrl(code: string | null): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (code) {
    url.searchParams.set('room', normalizeRoomCode(code));
  } else {
    url.searchParams.delete('room');
  }
  window.history.replaceState({}, '', url.toString());
}

/**
 * Picks a deterministic, dark-theme-friendly avatar color from a UID string.
 */
export function pickAvatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

/**
 * Returns 1–2 uppercase initials for a participant display name.
 */
export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}
