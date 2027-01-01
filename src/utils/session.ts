import type { RoomSession } from '../types/jamroom';

const USERNAME_KEY = 'jamroom_username';
const ACTIVE_ROOM_KEY = 'jamroom_active_room';

export function getSavedUsername(): string {
  try {
    return window.localStorage.getItem(USERNAME_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveUsername(username: string): void {
  try {
    window.localStorage.setItem(USERNAME_KEY, username.trim());
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}

export function getSavedSession(): RoomSession | null {
  try {
    const roomCode = window.localStorage.getItem(ACTIVE_ROOM_KEY);
    const username = window.localStorage.getItem(USERNAME_KEY);
    if (!roomCode || !username) return null;
    return { roomCode, username };
  } catch {
    return null;
  }
}

export function saveActiveRoomCode(roomCode: string): void {
  try {
    window.localStorage.setItem(ACTIVE_ROOM_KEY, roomCode);
  } catch {
    // Ignore storage errors
  }
}

export function clearActiveRoomCode(): void {
  try {
    window.localStorage.removeItem(ACTIVE_ROOM_KEY);
  } catch {
    // Ignore storage errors
  }
}

export type PresentationMode = 'video' | 'audio';

const PRESENTATION_MODE_KEY = 'jamify_presentation_mode';

export function getSavedPresentationMode(): PresentationMode {
  try {
    const saved = window.localStorage.getItem(PRESENTATION_MODE_KEY);
    return saved === 'audio' ? 'audio' : 'video';
  } catch {
    return 'video';
  }
}

export function savePresentationMode(mode: PresentationMode): void {
  try {
    window.localStorage.setItem(PRESENTATION_MODE_KEY, mode);
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}
