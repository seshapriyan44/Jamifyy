import type { Timestamp } from 'firebase/firestore';

export type RoomStatus = 'active' | 'ended';
export type ParticipantRole = 'host' | 'listener';
export type PlaybackSource = 'none' | 'youtube';
export type PlaybackStatus =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'ended'
  | 'error';
export type QueueItemSource = 'request' | 'youtube' | 'spotify';
export type QueueItemStatus = 'pending_source' | 'ready' | 'played';

/**
 * Shared validation constraints synchronized verbatim with firebase-blueprint.json
 * and firestore.rules so client validation and database security stay aligned.
 */
export const VALIDATION_LIMITS = {
  ROOM_CODE_LENGTH: 6,
  ROOM_CODE_PATTERN: /^[A-HJ-NP-Z2-9]{6}$/,
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  HEX_COLOR_PATTERN: /^#[0-9A-Fa-f]{6}$/,
  ROOM_NAME_MIN: 1,
  ROOM_NAME_MAX: 60,
  USERNAME_MIN: 2,
  USERNAME_MAX: 32,
  QUEUE_TITLE_MIN: 1,
  QUEUE_TITLE_MAX: 120,
  QUEUE_ARTIST_MAX: 80,
  QUEUE_URL_MAX: 300,
  YOUTUBE_VIDEO_ID_PATTERN: /^[a-zA-Z0-9_-]{11}$/,
  YOUTUBE_DURATION_TEXT_MAX: 16,
  YOUTUBE_SEARCH_MIN: 2,
  YOUTUBE_SEARCH_MAX: 120,
  QUEUE_MAX_ITEMS: 100,
  PLAYLIST_IMPORT_MAX: 100,
  PLAYLIST_URL_MAX: 500,
  ROOM_TTL_HOURS: 24,
} as const;

export const AVATAR_PALETTE = [
  '#C9F23D', // Acid lime
  '#60A5FA', // Slate blue
  '#F59E0B', // Warm amber
  '#A78BFA', // Soft violet
  '#34D399', // Sage mint
  '#F472B6', // Muted rose
  '#38BDF8', // Sky
  '#FB923C', // Copper orange
] as const;

export interface PlaybackState {
  isPlaying: boolean;
  currentTrackId: string;
  currentVideoId?: string;
  status?: PlaybackStatus;
  positionSeconds: number;
  source: PlaybackSource;
  updatedBy: string;
  updatedAt: Timestamp;
}

export interface Room {
  code: string;
  name: string;
  hostId: string;
  hostName: string;
  status: RoomStatus;
  playback: PlaybackState;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  expiresAt: Timestamp;
  roomInstanceId?: string;
}

export interface Participant {
  uid: string;
  username: string;
  role: ParticipantRole;
  avatarColor: string;
  isActive: boolean;
  joinedAt: Timestamp;
  lastSeenAt: Timestamp;
}

export interface QueueItem {
  id: string;
  title: string;
  artist: string;
  source: QueueItemSource;
  status: QueueItemStatus;
  externalUrl: string;
  addedByUid: string;
  addedByName: string;
  position: number;
  createdAt: Timestamp;
  // Optional YouTube metadata (Phase 2A) - omitted on legacy Phase 1 manual requests
  youtubeVideoId?: string;
  thumbnailUrl?: string;
  durationSeconds?: number;
  durationText?: string;
  // Scopes queue entries to the owning room instance when a room code is reused
  roomInstanceId?: string;
}

export interface YouTubeSearchResult {
  videoId: string;
  title: string;
  channelTitle: string;
  thumbnailUrl: string;
  durationSeconds: number | null;
  durationText: string | null;
  url: string;
}

export type YouTubePlaylistTrackStatus =
  | 'playable'
  | 'non_embeddable'
  | 'private'
  | 'deleted'
  | 'unavailable';

export interface YouTubePlaylistTrack {
  position: number;
  videoId: string;
  title: string;
  channelTitle: string;
  thumbnailUrl: string;
  durationSeconds: number | null;
  durationText: string | null;
  url: string;
  availability: YouTubePlaylistTrackStatus;
  embeddable: boolean;
  reason: string | null;
}

export interface YouTubePlaylistMetadata {
  playlistId: string;
  title: string;
  channelTitle: string;
  thumbnailUrl: string;
  totalItemCount: number;
  fetchedItemCount: number;
  playableCount: number;
  unavailableCount: number;
  truncated: boolean;
  maxItems: number;
}

export interface YouTubePlaylistResponse {
  playlist: YouTubePlaylistMetadata;
  tracks: YouTubePlaylistTrack[];
  cached: boolean;
}

export interface PlaylistImportBatchResult {
  insertedIds: string[];
  insertedCount: number;
  newQueueCount: number;
}

export interface RoomSession {
  roomCode: string;
  username: string;
}

export interface AppError {
  code: string;
  message: string;
  hint?: string;
}
