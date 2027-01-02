import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from '../firebase/config';
import { handleFirestoreError, OperationType } from '../firebase/errors';
import {
  VALIDATION_LIMITS,
  type Participant,
  type PlaybackSource,
  type PlaybackStatus,
  type PlaylistImportBatchResult,
  type QueueItem,
  type QueueItemStatus,
  type Room,
  type YouTubeSearchResult,
} from '../types/jamroom';
import { generateRoomCode, normalizeRoomCode, pickAvatarColor } from '../utils/roomCode';
import { isSafeExternalUrl } from '../utils/validation';

export type RoomLookupStatus = 'active' | 'not_found' | 'expired' | 'ended';

export interface RoomLookupResult {
  status: RoomLookupStatus;
  room: Room | null;
}

const MAX_CODE_ATTEMPTS = 8;

function roomDocRef(roomCode: string) {
  return doc(db, 'rooms', roomCode);
}

function participantDocRef(roomCode: string, uid: string) {
  return doc(db, 'rooms', roomCode, 'participants', uid);
}

function queueColRef(roomCode: string) {
  return collection(db, 'rooms', roomCode, 'queue');
}

function queueDocRef(roomCode: string, itemId: string) {
  return doc(db, 'rooms', roomCode, 'queue', itemId);
}

function generateQueueItemId(): string {
  if (typeof window !== 'undefined' && window.crypto?.randomUUID) {
    return window.crypto.randomUUID().replace(/-/g, '');
  }
  return `q_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function generateRoomInstanceId(): string {
  if (typeof window !== 'undefined' && window.crypto?.randomUUID) {
    return window.crypto.randomUUID().replace(/-/g, '');
  }
  return `inst_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

function isPermissionDeniedError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  const msg = error instanceof Error ? error.message : String(error);
  return code === 'permission-denied' || msg.toLowerCase().includes('permission');
}

/**
 * Checks whether a room exists and is still active and unexpired.
 */
export async function lookupRoom(rawCode: string): Promise<RoomLookupResult> {
  const code = normalizeRoomCode(rawCode);
  if (!VALIDATION_LIMITS.ROOM_CODE_PATTERN.test(code)) {
    return { status: 'not_found', room: null };
  }
  const path = `rooms/${code}`;
  try {
    const snap = await getDoc(roomDocRef(code));
    if (!snap.exists()) {
      return { status: 'not_found', room: null };
    }
    const room = snap.data() as Room;
    if (room.status === 'ended') {
      return { status: 'ended', room };
    }
    const expiresAtMs = room.expiresAt?.toMillis?.() ?? 0;
    if (expiresAtMs > 0 && expiresAtMs <= Date.now()) {
      return { status: 'expired', room };
    }
    return { status: 'active', room };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

/**
 * Generates a unique 6-character room code (checking Firestore for collisions),
 * then atomically creates the room document and the host's participant document.
 */
export async function createRoom(params: {
  uid: string;
  username: string;
  roomName?: string;
}): Promise<Room> {
  const cleanUsername = params.username.trim().slice(0, VALIDATION_LIMITS.USERNAME_MAX);
  if (cleanUsername.length < VALIDATION_LIMITS.USERNAME_MIN) {
    throw new Error(`Username must be at least ${VALIDATION_LIMITS.USERNAME_MIN} characters.`);
  }
  const defaultRoomName = `${cleanUsername}'s Room`;
  const cleanRoomName = (params.roomName?.trim() || defaultRoomName).slice(
    0,
    VALIDATION_LIMITS.ROOM_NAME_MAX,
  );

  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
    const candidate = generateRoomCode();
    try {
      const existingSnap = await getDoc(roomDocRef(candidate));
      if (existingSnap.exists()) {
        continue;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `rooms/${candidate}`);
    }

    const expiresAt = Timestamp.fromDate(
      new Date(Date.now() + VALIDATION_LIMITS.ROOM_TTL_HOURS * 60 * 60 * 1000),
    );
    const path = `rooms/${candidate}`;

    const roomPayload = {
      code: candidate,
      name: cleanRoomName,
      hostId: params.uid,
      hostName: cleanUsername,
      status: 'active' as const,
      roomInstanceId: generateRoomInstanceId(),
      playback: {
        isPlaying: false,
        currentTrackId: '',
        currentVideoId: '',
        status: 'idle' as const,
        positionSeconds: 0,
        source: 'none' as const,
        updatedBy: params.uid,
        updatedAt: serverTimestamp(),
      },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      expiresAt,
    };

    const participantPayload = {
      uid: params.uid,
      username: cleanUsername,
      role: 'host' as const,
      avatarColor: pickAvatarColor(params.uid),
      isActive: true,
      joinedAt: serverTimestamp(),
      lastSeenAt: serverTimestamp(),
    };

    try {
      // Atomic batch satisfies the Firestore rule verifying existsAfter(host participant doc)
      const batch = writeBatch(db);
      batch.set(roomDocRef(candidate), roomPayload);
      batch.set(participantDocRef(candidate, params.uid), participantPayload);
      await batch.commit();

      const createdSnap = await getDoc(roomDocRef(candidate));
      return createdSnap.data() as Room;
    } catch (error) {
      // Guard against TOCTOU race where another host claimed the same code between check and commit.
      try {
        const collisionCheck = await getDoc(roomDocRef(candidate));
        if (collisionCheck.exists() && collisionCheck.data()?.hostId !== params.uid) {
          continue;
        }
      } catch {
        // Fall through to report the original commit error
      }
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  throw new Error('Could not generate a unique room code. Please try again.');
}

/**
 * Validates that a room is active & unexpired, then adds or refreshes the caller's participant record.
 */
export async function joinRoom(params: {
  roomCode: string;
  uid: string;
  username: string;
  skipWriteIfCurrent?: boolean;
}): Promise<Room> {
  const code = normalizeRoomCode(params.roomCode);
  const cleanUsername = params.username.trim().slice(0, VALIDATION_LIMITS.USERNAME_MAX);
  if (cleanUsername.length < VALIDATION_LIMITS.USERNAME_MIN) {
    throw new Error(`Username must be at least ${VALIDATION_LIMITS.USERNAME_MIN} characters.`);
  }
  const lookup = await lookupRoom(code);

  if (lookup.status === 'not_found' || !lookup.room) {
    throw new Error('Room not found. Double-check the 6-character code and try again.');
  }
  if (lookup.status === 'ended') {
    throw new Error('This listening room has been ended by the host.');
  }
  if (lookup.status === 'expired') {
    throw new Error('This listening room has expired. Ask the host to create a new room.');
  }

  const participantPath = `rooms/${code}/participants/${params.uid}`;
  const ref = participantDocRef(code, params.uid);
  const isHost = lookup.room.hostId === params.uid;

  try {
    const existingParticipant = await getDoc(ref);
    if (existingParticipant.exists()) {
      const existingData = existingParticipant.data() as Participant;
      // Avoid redundant write immediately after createRoom/joinRoom or refresh when nothing changed
      if (
        params.skipWriteIfCurrent &&
        existingData.isActive &&
        existingData.username === cleanUsername
      ) {
        return lookup.room;
      }
      await updateDoc(ref, {
        username: cleanUsername,
        avatarColor: pickAvatarColor(params.uid),
        isActive: true,
        lastSeenAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        uid: params.uid,
        username: cleanUsername,
        role: isHost ? 'host' : 'listener',
        avatarColor: pickAvatarColor(params.uid),
        isActive: true,
        joinedAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
      });
    }
    return lookup.room;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, participantPath);
  }
}

/**
 * Removes the caller's own participant document when leaving a room.
 */
export async function leaveRoom(roomCode: string, uid: string): Promise<void> {
  const code = normalizeRoomCode(roomCode);
  const path = `rooms/${code}/participants/${uid}`;
  try {
    await deleteDoc(participantDocRef(code, uid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/**
 * Disconnects an active listener from the room without banning them.
 * The disconnected participant can rejoin immediately with the same room code and UID.
 * Authorized atomically by Firestore security rules.
 */
export async function disconnectParticipant(params: {
  roomCode: string;
  hostUid: string;
  targetUid: string;
}): Promise<void> {
  const code = normalizeRoomCode(params.roomCode);
  if (!VALIDATION_LIMITS.ROOM_CODE_PATTERN.test(code)) {
    throw new Error('Invalid room code.');
  }
  if (!params.targetUid || params.targetUid === params.hostUid) {
    throw new Error('You cannot disconnect yourself from the room.');
  }

  const path = `rooms/${code}/participants/${params.targetUid}`;
  try {
    await runTransaction(db, async (tx) => {
      const roomRef = roomDocRef(code);
      const participantRef = participantDocRef(code, params.targetUid);

      const roomSnap = await tx.get(roomRef);
      if (!roomSnap.exists()) {
        throw new Error('This room is no longer available.');
      }
      const room = roomSnap.data() as Room;
      if (room.status !== 'active') {
        throw new Error('This room has already ended.');
      }
      const expiresAtMs = room.expiresAt?.toMillis?.() ?? 0;
      if (expiresAtMs > 0 && expiresAtMs <= Date.now()) {
        throw new Error('This room has expired.');
      }
      if (room.hostId !== params.hostUid) {
        throw new Error('Only the room host can disconnect participants.');
      }
      if (params.targetUid === room.hostId) {
        throw new Error('The room host cannot be disconnected.');
      }

      const participantSnap = await tx.get(participantRef);
      if (!participantSnap.exists()) {
        throw new Error('This participant has already left the room.');
      }
      const participant = participantSnap.data() as Participant;
      if (participant.role === 'host') {
        throw new Error('The room host cannot be disconnected.');
      }

      tx.delete(participantRef);
    });
  } catch (error) {
    if (error instanceof Error && !isPermissionDeniedError(error) && !error.message.startsWith('{')) {
      throw error;
    }
    if (isPermissionDeniedError(error)) {
      throw new Error('Could not disconnect participant. Make sure you are the host of an active room.');
    }
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/**
 * Atomically transfers host ownership to another active listener in the room.
 * Updates room.hostId, room.hostName, and both participant role documents in a
 * single Firestore transaction without touching playback, queue, or expiry fields.
 */
export async function transferHost(params: {
  roomCode: string;
  currentHostUid: string;
  targetUid: string;
}): Promise<{ newHostName: string }> {
  const code = normalizeRoomCode(params.roomCode);
  if (!VALIDATION_LIMITS.ROOM_CODE_PATTERN.test(code)) {
    throw new Error('Invalid room code.');
  }
  if (!params.targetUid || params.targetUid === params.currentHostUid) {
    throw new Error('Choose another participant to transfer host ownership to.');
  }

  const path = `rooms/${code}`;
  try {
    return await runTransaction(db, async (tx) => {
      const roomRef = roomDocRef(code);
      const currentHostRef = participantDocRef(code, params.currentHostUid);
      const targetRef = participantDocRef(code, params.targetUid);

      const roomSnap = await tx.get(roomRef);
      if (!roomSnap.exists()) {
        throw new Error('This room is no longer available.');
      }
      const room = roomSnap.data() as Room;
      if (room.status !== 'active') {
        throw new Error('This room has already ended.');
      }
      const expiresAtMs = room.expiresAt?.toMillis?.() ?? 0;
      if (expiresAtMs > 0 && expiresAtMs <= Date.now()) {
        throw new Error('This room has expired.');
      }
      if (room.hostId !== params.currentHostUid) {
        throw new Error('Only the current room host can transfer ownership.');
      }

      const currentHostSnap = await tx.get(currentHostRef);
      if (!currentHostSnap.exists()) {
        throw new Error('Your host record could not be verified. Rejoin the room and try again.');
      }
      const currentHostData = currentHostSnap.data() as Participant;
      if (currentHostData.role !== 'host') {
        throw new Error('Only the current room host can transfer ownership.');
      }

      const targetSnap = await tx.get(targetRef);
      if (!targetSnap.exists()) {
        throw new Error('That participant is no longer in the room.');
      }
      const targetData = targetSnap.data() as Participant;
      if (targetData.role !== 'listener') {
        throw new Error('Host ownership can only be transferred to an active listener.');
      }

      const newHostName = targetData.username;
      if (
        newHostName.length < VALIDATION_LIMITS.USERNAME_MIN ||
        newHostName.length > VALIDATION_LIMITS.USERNAME_MAX
      ) {
        throw new Error('Target participant does not have a valid display name.');
      }

      tx.update(roomRef, {
        hostId: params.targetUid,
        hostName: newHostName,
        updatedAt: serverTimestamp(),
      });
      tx.update(currentHostRef, {
        role: 'listener',
        lastSeenAt: serverTimestamp(),
      });
      tx.update(targetRef, {
        role: 'host',
        lastSeenAt: serverTimestamp(),
      });

      return { newHostName };
    });
  } catch (error) {
    if (error instanceof Error && !isPermissionDeniedError(error) && !error.message.startsWith('{')) {
      throw error;
    }
    if (isPermissionDeniedError(error)) {
      throw new Error('Could not transfer host ownership. Make sure you are still the active host.');
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Allows the room host to mark a room as ended (locks all subsequent room updates via rules).
 */
export async function endRoom(roomCode: string): Promise<void> {
  const code = normalizeRoomCode(roomCode);
  const path = `rooms/${code}`;
  try {
    await updateDoc(roomDocRef(code), {
      status: 'ended',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Adds a real Firestore-backed track request to the shared queue.
 * Clearly marked as source='request' / status='pending_source' until YouTube integration arrives.
 */
export async function addQueueRequest(params: {
  roomCode: string;
  uid: string;
  username: string;
  title: string;
  artist?: string;
  externalUrl?: string;
  roomInstanceId?: string;
}): Promise<string> {
  const code = normalizeRoomCode(params.roomCode);
  const id = generateQueueItemId();
  const path = `rooms/${code}/queue/${id}`;
  const cleanTitle = params.title.trim().slice(0, VALIDATION_LIMITS.QUEUE_TITLE_MAX);
  const cleanArtist = (params.artist?.trim() ?? '').slice(0, VALIDATION_LIMITS.QUEUE_ARTIST_MAX);
  const cleanUrl = (params.externalUrl?.trim() ?? '').slice(0, VALIDATION_LIMITS.QUEUE_URL_MAX);
  const cleanInstanceId = params.roomInstanceId?.trim() ?? '';

  if (cleanTitle.length < VALIDATION_LIMITS.QUEUE_TITLE_MIN) {
    throw new Error('Enter a song title before adding it to the queue.');
  }
  if (!isSafeExternalUrl(cleanUrl)) {
    throw new Error('Only valid HTTPS links up to 300 characters are supported.');
  }
  if (cleanInstanceId && !VALIDATION_LIMITS.ID_PATTERN.test(cleanInstanceId)) {
    throw new Error('Invalid room instance identifier.');
  }

  // Read the authoritative participant name so addedByName always matches Firestore security rules
  let authorName = params.username.trim().slice(0, VALIDATION_LIMITS.USERNAME_MAX);
  try {
    const memberSnap = await getDoc(participantDocRef(code, params.uid));
    if (!memberSnap.exists()) {
      throw new Error('You must be in this room to add songs to the queue.');
    }
    const memberData = memberSnap.data() as Participant;
    authorName = memberData.username;
  } catch (error) {
    if (error instanceof Error && error.message.includes('must be in this room')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.GET, `rooms/${code}/participants/${params.uid}`);
  }

  const payload: Record<string, unknown> = {
    id,
    title: cleanTitle,
    artist: cleanArtist,
    source: 'request',
    status: 'pending_source',
    externalUrl: cleanUrl,
    addedByUid: params.uid,
    addedByName: authorName,
    position: Date.now(),
    createdAt: serverTimestamp(),
  };

  if (cleanInstanceId) {
    payload.roomInstanceId = cleanInstanceId;
  }

  try {
    await setDoc(queueDocRef(code, id), payload);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

/**
 * Adds a real YouTube Data API v3 search result to the shared Firestore queue.
 * Marks source='youtube' and status='ready' for upcoming Phase 2B IFrame playback.
 */
export async function addYouTubeTrackToQueue(params: {
  roomCode: string;
  uid: string;
  username: string;
  track: YouTubeSearchResult;
  roomInstanceId?: string;
}): Promise<string> {
  const code = normalizeRoomCode(params.roomCode);
  const videoId = params.track.videoId.trim();
  if (!VALIDATION_LIMITS.YOUTUBE_VIDEO_ID_PATTERN.test(videoId)) {
    throw new Error('Invalid YouTube video ID.');
  }

  const cleanTitle = params.track.title.trim().slice(0, VALIDATION_LIMITS.QUEUE_TITLE_MAX);
  if (cleanTitle.length < VALIDATION_LIMITS.QUEUE_TITLE_MIN) {
    throw new Error('Selected video is missing a title.');
  }

  const cleanChannel = params.track.channelTitle.trim().slice(0, VALIDATION_LIMITS.QUEUE_ARTIST_MAX);
  const cleanThumb = params.track.thumbnailUrl.trim().slice(0, VALIDATION_LIMITS.QUEUE_URL_MAX);
  if (cleanThumb && !isSafeExternalUrl(cleanThumb)) {
    throw new Error('Selected video has an invalid thumbnail URL.');
  }

  const cleanInstanceId = params.roomInstanceId?.trim() ?? '';
  if (cleanInstanceId && !VALIDATION_LIMITS.ID_PATTERN.test(cleanInstanceId)) {
    throw new Error('Invalid room instance identifier.');
  }

  const id = generateQueueItemId();
  const path = `rooms/${code}/queue/${id}`;

  // Fetch authoritative participant display name so Firestore security rules pass strictly
  let authorName = params.username.trim().slice(0, VALIDATION_LIMITS.USERNAME_MAX);
  try {
    const memberSnap = await getDoc(participantDocRef(code, params.uid));
    if (!memberSnap.exists()) {
      throw new Error('You must be in this room to add songs to the queue.');
    }
    authorName = (memberSnap.data() as Participant).username;
  } catch (error) {
    if (error instanceof Error && error.message.includes('must be in this room')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.GET, `rooms/${code}/participants/${params.uid}`);
  }

  const payload: Record<string, unknown> = {
    id,
    title: cleanTitle,
    artist: cleanChannel,
    source: 'youtube',
    status: 'ready',
    externalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    youtubeVideoId: videoId,
    thumbnailUrl: cleanThumb,
    addedByUid: params.uid,
    addedByName: authorName,
    position: Date.now(),
    createdAt: serverTimestamp(),
  };

  if (cleanInstanceId) {
    payload.roomInstanceId = cleanInstanceId;
  }

  if (
    typeof params.track.durationSeconds === 'number' &&
    Number.isFinite(params.track.durationSeconds) &&
    params.track.durationSeconds >= 0 &&
    params.track.durationSeconds <= 86400
  ) {
    payload.durationSeconds = params.track.durationSeconds;
  }

  if (typeof params.track.durationText === 'string' && params.track.durationText.trim()) {
    payload.durationText = params.track.durationText
      .trim()
      .slice(0, VALIDATION_LIMITS.YOUTUBE_DURATION_TEXT_MAX);
  }

  try {
    await setDoc(queueDocRef(code, id), payload);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export interface BatchQueuePlan {
  remainingCapacity: number;
  basePosition: number;
  newQueueCount: number;
  positions: number[];
}

/**
 * Pure planner that enforces the 100-item active queue limit without silent truncation
 * and guarantees strictly increasing positions above every existing queue entry.
 */
export function computeYouTubeBatchPlan(params: {
  existingPositions: number[];
  tracksToAdd: number;
  nowMs?: number;
  maxQueueItems?: number;
}): BatchQueuePlan {
  const maxQueueItems = params.maxQueueItems ?? VALIDATION_LIMITS.QUEUE_MAX_ITEMS;
  const existingCount = params.existingPositions.length;
  const remainingCapacity = Math.max(0, maxQueueItems - existingCount);

  if (params.tracksToAdd <= 0) {
    throw new Error('Select at least one playable track to import.');
  }

  if (params.tracksToAdd > VALIDATION_LIMITS.PLAYLIST_IMPORT_MAX) {
    throw new Error(
      `You can import up to ${VALIDATION_LIMITS.PLAYLIST_IMPORT_MAX} tracks at a time.`,
    );
  }

  if (remainingCapacity === 0) {
    throw new Error(
      `The room queue is full (${existingCount}/${maxQueueItems} tracks). Remove some tracks before importing a playlist.`,
    );
  }

  if (params.tracksToAdd > remainingCapacity) {
    const excess = params.tracksToAdd - remainingCapacity;
    throw new Error(
      `Only ${remainingCapacity} ${remainingCapacity === 1 ? 'spot' : 'spots'} left in the queue (${existingCount}/${maxQueueItems} used). Deselect ${excess} ${excess === 1 ? 'track' : 'tracks'} before importing.`,
    );
  }

  const maxExistingPosition = params.existingPositions.reduce(
    (max, pos) => (typeof pos === 'number' && Number.isFinite(pos) && pos > max ? pos : max),
    0,
  );
  const nowMs = params.nowMs ?? Date.now();
  const basePosition = Math.max(nowMs, maxExistingPosition + 1);
  const positions = Array.from({ length: params.tracksToAdd }, (_, index) => basePosition + index);

  return {
    remainingCapacity,
    basePosition,
    newQueueCount: existingCount + params.tracksToAdd,
    positions,
  };
}

function buildValidatedYouTubeQueuePayload(params: {
  id: string;
  uid: string;
  authorName: string;
  track: YouTubeSearchResult;
  position: number;
  roomInstanceId: string;
}): Record<string, unknown> {
  const videoId = params.track.videoId.trim();
  if (!VALIDATION_LIMITS.YOUTUBE_VIDEO_ID_PATTERN.test(videoId)) {
    throw new Error('One or more selected tracks have an invalid YouTube video ID.');
  }

  const cleanTitle = params.track.title.trim().slice(0, VALIDATION_LIMITS.QUEUE_TITLE_MAX);
  if (cleanTitle.length < VALIDATION_LIMITS.QUEUE_TITLE_MIN) {
    throw new Error('One or more selected tracks are missing a title.');
  }

  const cleanChannel = params.track.channelTitle.trim().slice(0, VALIDATION_LIMITS.QUEUE_ARTIST_MAX);
  const cleanThumb = params.track.thumbnailUrl.trim().slice(0, VALIDATION_LIMITS.QUEUE_URL_MAX);
  if (cleanThumb && !isSafeExternalUrl(cleanThumb)) {
    throw new Error('One or more selected tracks have an invalid thumbnail URL.');
  }

  const payload: Record<string, unknown> = {
    id: params.id,
    title: cleanTitle,
    artist: cleanChannel,
    source: 'youtube',
    status: 'ready',
    externalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    youtubeVideoId: videoId,
    thumbnailUrl: cleanThumb,
    addedByUid: params.uid,
    addedByName: params.authorName,
    position: params.position,
    createdAt: serverTimestamp(),
  };

  if (params.roomInstanceId) {
    payload.roomInstanceId = params.roomInstanceId;
  }

  if (
    typeof params.track.durationSeconds === 'number' &&
    Number.isFinite(params.track.durationSeconds) &&
    params.track.durationSeconds >= 0 &&
    params.track.durationSeconds <= 86400
  ) {
    payload.durationSeconds = params.track.durationSeconds;
  }

  if (typeof params.track.durationText === 'string' && params.track.durationText.trim()) {
    payload.durationText = params.track.durationText
      .trim()
      .slice(0, VALIDATION_LIMITS.YOUTUBE_DURATION_TEXT_MAX);
  }

  return payload;
}

/**
 * Atomically inserts multiple playable YouTube tracks into the shared queue using writeBatch.
 * Preserves exact playlist order, prevents position collisions, respects roomInstanceId isolation,
 * and enforces the 100-item active queue limit without silent truncation.
 */
export async function addYouTubeTracksBatch(params: {
  roomCode: string;
  uid: string;
  username: string;
  tracks: YouTubeSearchResult[];
  roomInstanceId?: string;
}): Promise<PlaylistImportBatchResult> {
  const code = normalizeRoomCode(params.roomCode);
  if (!VALIDATION_LIMITS.ROOM_CODE_PATTERN.test(code)) {
    throw new Error('Invalid room code.');
  }

  if (!Array.isArray(params.tracks) || params.tracks.length === 0) {
    throw new Error('Select at least one playable track to import.');
  }

  if (params.tracks.length > VALIDATION_LIMITS.PLAYLIST_IMPORT_MAX) {
    throw new Error(
      `You can import up to ${VALIDATION_LIMITS.PLAYLIST_IMPORT_MAX} tracks at a time.`,
    );
  }

  const cleanInstanceId = params.roomInstanceId?.trim() ?? '';
  if (cleanInstanceId && !VALIDATION_LIMITS.ID_PATTERN.test(cleanInstanceId)) {
    throw new Error('Invalid room instance identifier.');
  }

  // Fetch authoritative participant display name so Firestore security rules pass strictly
  let authorName = params.username.trim().slice(0, VALIDATION_LIMITS.USERNAME_MAX);
  try {
    const memberSnap = await getDoc(participantDocRef(code, params.uid));
    if (!memberSnap.exists()) {
      throw new Error('You must be in this room to import a playlist into the queue.');
    }
    authorName = (memberSnap.data() as Participant).username;
  } catch (error) {
    if (error instanceof Error && error.message.includes('must be in this room')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.GET, `rooms/${code}/participants/${params.uid}`);
  }

  // Read current active queue for accurate capacity checking & collision-free positioning
  let existingPositions: number[] = [];
  try {
    const queueQuery = cleanInstanceId
      ? query(
          queueColRef(code),
          where('roomInstanceId', '==', cleanInstanceId),
          limit(VALIDATION_LIMITS.QUEUE_MAX_ITEMS),
        )
      : query(
          queueColRef(code),
          orderBy('position', 'asc'),
          limit(VALIDATION_LIMITS.QUEUE_MAX_ITEMS),
        );
    const snapshot = await getDocs(queueQuery);
    existingPositions = snapshot.docs.map((d) => {
      const pos = d.data()?.position;
      return typeof pos === 'number' && Number.isFinite(pos) ? pos : 0;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `rooms/${code}/queue`);
  }

  const plan = computeYouTubeBatchPlan({
    existingPositions,
    tracksToAdd: params.tracks.length,
  });

  // Pre-validate every track and prepare unique IDs before committing the atomic batch
  const usedIds = new Set<string>();
  const batchEntries = params.tracks.map((track, index) => {
    let id = generateQueueItemId();
    while (usedIds.has(id)) {
      id = generateQueueItemId();
    }
    usedIds.add(id);

    const payload = buildValidatedYouTubeQueuePayload({
      id,
      uid: params.uid,
      authorName,
      track,
      position: plan.positions[index],
      roomInstanceId: cleanInstanceId,
    });

    return { id, payload };
  });

  const batch = writeBatch(db);
  for (const entry of batchEntries) {
    batch.set(queueDocRef(code, entry.id), entry.payload);
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `rooms/${code}/queue`);
  }

  return {
    insertedIds: batchEntries.map((entry) => entry.id),
    insertedCount: batchEntries.length,
    newQueueCount: plan.newQueueCount,
  };
}

/**
 * Removes a queue item (allowed for the participant who added it or the room host).
 */
export async function removeQueueItem(roomCode: string, itemId: string): Promise<void> {
  const code = normalizeRoomCode(roomCode);
  const path = `rooms/${code}/queue/${itemId}`;
  try {
    await deleteDoc(queueDocRef(code, itemId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/**
 * Allows the room host to update a queue item's readiness/played status.
 */
export async function updateQueueItemStatus(
  roomCode: string,
  itemId: string,
  status: QueueItemStatus,
): Promise<void> {
  const code = normalizeRoomCode(roomCode);
  const path = `rooms/${code}/queue/${itemId}`;
  try {
    await updateDoc(queueDocRef(code, itemId), { status });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export interface PlaybackStateUpdate {
  isPlaying: boolean;
  currentTrackId: string;
  currentVideoId: string;
  status: PlaybackStatus;
  positionSeconds: number;
  source: PlaybackSource;
}

/**
 * Updates shared room playback state. Firestore rules enforce that only the
 * room host can perform this write and only while the room is active.
 */
export async function updatePlaybackState(
  roomCode: string,
  uid: string,
  update: PlaybackStateUpdate,
): Promise<void> {
  const code = normalizeRoomCode(roomCode);
  const path = `rooms/${code}`;
  const cleanTrackId = update.currentTrackId.trim().slice(0, 128);
  const cleanVideoId = update.currentVideoId.trim();

  if (cleanVideoId && !VALIDATION_LIMITS.YOUTUBE_VIDEO_ID_PATTERN.test(cleanVideoId)) {
    throw new Error('Invalid YouTube video ID for playback.');
  }

  const clampedPosition = Number.isFinite(update.positionSeconds)
    ? Math.max(0, Math.min(86400, Math.round(update.positionSeconds * 10) / 10))
    : 0;

  try {
    await updateDoc(roomDocRef(code), {
      playback: {
        isPlaying: Boolean(update.isPlaying),
        currentTrackId: cleanTrackId,
        currentVideoId: cleanVideoId,
        status: update.status,
        positionSeconds: clampedPosition,
        source: cleanVideoId ? 'youtube' : update.source,
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      },
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// --- Real-Time Listeners (strictly bounded & authenticated) ---

export function subscribeToRoom(
  roomCode: string,
  onData: (room: Room | null) => void,
  onError: (error: unknown) => void,
): Unsubscribe {
  const code = normalizeRoomCode(roomCode);
  const path = `rooms/${code}`;
  return onSnapshot(
    roomDocRef(code),
    (snapshot) => {
      onData(snapshot.exists() ? (snapshot.data() as Room) : null);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        onError(wrapped);
      }
    },
  );
}

export function subscribeToParticipants(
  roomCode: string,
  onData: (participants: Participant[]) => void,
  onError: (error: unknown) => void,
): Unsubscribe {
  const code = normalizeRoomCode(roomCode);
  const path = `rooms/${code}/participants`;
  const q = query(
    collection(db, 'rooms', code, 'participants'),
    orderBy('joinedAt', 'asc'),
    limit(50),
  );
  return onSnapshot(
    q,
    (snapshot) => {
      onData(snapshot.docs.map((d) => d.data() as Participant));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped);
      }
    },
  );
}

export function subscribeToQueue(
  roomCode: string,
  onData: (items: QueueItem[]) => void,
  onError: (error: unknown) => void,
  roomInstanceId?: string,
): Unsubscribe {
  const code = normalizeRoomCode(roomCode);
  const path = `rooms/${code}/queue`;
  const cleanInstanceId = roomInstanceId?.trim() ?? '';
  // When roomInstanceId is present, filter by equality and sort client-side so
  // stale items from reused room codes are excluded without requiring a composite index.
  const q = cleanInstanceId
    ? query(queueColRef(code), where('roomInstanceId', '==', cleanInstanceId), limit(100))
    : query(queueColRef(code), orderBy('position', 'asc'), limit(100));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => d.data() as QueueItem);
      if (cleanInstanceId) {
        items.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
      }
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped);
      }
    },
  );
}

/**
 * Subscribes a member to their own participant document so unexpected removal
 * (host Disconnect) tears down listeners immediately without any ban record.
 */
export function subscribeToMyParticipant(
  roomCode: string,
  uid: string,
  onData: (participant: Participant | null) => void,
  onError: (error: unknown) => void,
): Unsubscribe {
  const code = normalizeRoomCode(roomCode);
  const path = `rooms/${code}/participants/${uid}`;
  return onSnapshot(
    participantDocRef(code, uid),
    (snapshot) => {
      onData(snapshot.exists() ? (snapshot.data() as Participant) : null);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        onError(wrapped);
      }
    },
  );
}
