# Jamify Security Specification

## 1. Data & Authorization Invariants

1. **Identity & Authentication**: All room reads and writes require an authenticated Firebase session (`request.auth != null`), established internally via Firebase Anonymous Authentication. Unmatched paths are denied by a global catch-all rule.
2. **Room Identity & Instance Isolation**:
   - A room document ID (`roomId`) must strictly match its `code` field and conform to `^[A-HJ-NP-Z2-9]{6}$`.
   - Every newly created room requires a unique, immutable `roomInstanceId`. Its presence and value cannot change after creation.
   - Active membership and host checks require `participant.joinedAt >= room.createdAt`, preventing stale participant documents left over from a deleted room instance from inheriting access if a 6-character room code is later reused.
   - Queue items created in rooms with `roomInstanceId` must carry the matching immutable `roomInstanceId`. Queue `get`, `list`, `update`, and `delete` enforce the current room's `roomInstanceId` (legacy rooms without `roomInstanceId` continue to work without migration).
3. **Room Expiry & Terminal State Locking**:
   - Newly created rooms must set `expiresAt` in `(request.time, request.time + 25h]` (supporting the 24-hour TTL with clock-skew buffer). `createdAt` and `expiresAt` are immutable.
   - Once `room.status == 'ended'` or `room.expiresAt <= request.time`, room updates, participant creation/updates, host disconnects, and queue mutations are rejected.
4. **Operational Host Authority Requires Current Membership**:
   - `isRoomHost(roomId)` requires **both**:
     1. `room.hostId == request.auth.uid`, and
     2. An active participant document for `request.auth.uid` with `role == 'host'`, `isActive == true`, and `joinedAt >= room.createdAt`.
   - A departed host (who deleted their participant doc) retains zero operational host privileges: they cannot update playback, rename/end/delete the room, disconnect participants, transfer host ownership, or update/delete queue items using host privileges.
   - Voluntary host departure or unexpected browser closure does **not** automatically change `room.hostId` or elect a new host. If the original host rejoins an active, unexpired room with the same Firebase Anonymous Auth UID, they regain `role == 'host'` and active host privileges immediately.
5. **Atomic Room Creation**: Creating a room must atomically create the host's participant document in the same batch with `role == 'host'`, `isActive == true`, and `joinedAt == request.time == room.createdAt`.
6. **Participant Ownership & Role Integrity**:
   - Users may only create their own `/rooms/{roomId}/participants/{userId}` document (`userId == request.auth.uid`, `isActive == true`, `joinedAt == request.time`, `lastSeenAt == request.time`) inside an active, unexpired room.
   - On create, `role == 'host'` is allowed strictly when `getAfter(room).data.hostId == request.auth.uid`; otherwise `role` must be `'listener'`.
   - Self-updates require `existing().joinedAt >= room.createdAt`, keep `role`, `uid`, and `joinedAt` immutable, require `incoming().isActive == true` (preventing self-deactivation while preserving `joinRoom()` recovery of any legacy inactive doc), and only touch `['username', 'avatarColor', 'isActive', 'lastSeenAt']`.
   - Voluntary leave allows any authenticated user to delete their own participant document (`userId == request.auth.uid`).
7. **Reversible Disconnect (No Permanent Ban)**:
   - Only an active host (`isRoomHost(roomId)`) of an active, unexpired room may disconnect another active listener (`userId != request.auth.uid && existing().role == 'listener'`) by deleting that listener's participant document.
   - Disconnect does **not** create a ban record. Once disconnected, the user immediately loses access to participants, queue reads/writes/deletes, and all host-protected paths, but may `get` the room document (to resolve status/join flow) and immediately rejoin the same room code with the same Firebase Anonymous Auth UID.
8. **Atomic Host Transfer**:
   - Only the active host of an active, unexpired room can transfer ownership, and only to an existing active listener in the same room instance (`role == 'listener'`, `isActive == true`, `joinedAt >= room.createdAt`).
   - A single atomic transaction/batch must simultaneously:
     - Update `/rooms/{roomId}` with only `['hostId', 'hostName', 'updatedAt']`, setting `hostName` to the target listener's exact current `username`.
     - Demote the outgoing host's participant document (`role: 'host' -> 'listener'`, only `['role', 'lastSeenAt']`).
     - Promote the incoming host's participant document (`role: 'listener' -> 'host'`, only `['role', 'lastSeenAt']`, `isActive` remaining `true`).
   - Room `status` must remain `'active'` after the batch, and `playback`, `queue`, `code`, `createdAt`, `expiresAt`, and `roomInstanceId` cannot be modified during transfer.
   - After transfer completes, the previous host is a normal listener and immediately loses all host privileges; the new host gains them immediately.
9. **Queue Membership Gate**:
   - Only active current members (`isRoomMember(roomId)`) may `get`, `list`, or `create` items in `/rooms/{roomId}/queue`, and all queue reads/writes/deletes are scoped to the room's current `roomInstanceId` (when present on the room document).
   - Queue item creation requires `addedByUid == request.auth.uid`, `addedByName` matching the caller's participant `username`, matching `roomInstanceId` presence/value, `createdAt == request.time`, and an active, unexpired room.
   - Only the active current host (`isRoomHost(roomId)`) may `update` current-instance queue items, restricted strictly to `['status', 'position']` (`roomInstanceId` is immutable).
   - Queue item deletion (`allow delete`) requires active room membership, an active unexpired room, and matching `roomInstanceId`:
     `isRoomMember(roomId) && isRoomActive(roomId) && matchesQueueRoomInstance(get(roomPath(roomId)).data, existing()) && (existing().addedByUid == request.auth.uid || isRoomHost(roomId))`.
     Disconnected participants, departed participants, departed hosts, and non-members cannot delete any queue item.
10. **Legacy Kick Records Are Inert**:
    - `/rooms/{roomId}/kicks/{userId}` denies all reads and writes (`allow read, write: if false;`). Existing legacy kick documents have no effect on room access or rejoining.
11. **No Room Scraping**: Blanket `allow list` on `/rooms` is strictly forbidden; listing is restricted to `resource.data.hostId == request.auth.uid`.
12. **Temporal Integrity & Strict Schema Bounds**: `createdAt`, `updatedAt`, `joinedAt`, `lastSeenAt`, and `playback.updatedAt` must equal `request.time`. Every document enforces `keys().hasAll(...) && keys().hasOnly(...)` in standalone `isValid*()` helpers on both create and update, `affectedKeys().hasOnly(...)` on every update action branch, and explicit `.size()` / regex bounds on all IDs and strings.

## 2. Adversarial Test Matrix

| # | Scenario / Attack Vector | Target Path | Action | Expected Result |
|---|--------------------------|-------------|--------|-----------------|
| 1 | Unauthenticated read | `/rooms/K7M9P2` | `get` with `auth == null` | `PERMISSION_DENIED` |
| 2 | Room list scraping | `/rooms` | `list` without `hostId == auth.uid` filter | `PERMISSION_DENIED` |
| 3 | Listener hijacks playback | `/rooms/K7M9P2` | `update` `playback` as non-host | `PERMISSION_DENIED` |
| 4 | Non-host attempts host reassignment | `/rooms/K7M9P2` | `update` `hostId` as listener | `PERMISSION_DENIED` |
| 5 | Shadow field injection | `/rooms/K7M9P2` | `create` room with `{ isVerified: true }` | `PERMISSION_DENIED` |
| 6 | Self-assigned host role on join | `/rooms/K7M9P2/participants/bob` | `create` with `{ role: 'host' }` when `room.hostId != 'bob'` | `PERMISSION_DENIED` |
| 7 | Inactive participant join | `/rooms/K7M9P2/participants/bob` | `create` with `{ isActive: false }` | `PERMISSION_DENIED` |
| 8 | Cross-user participant edit | `/rooms/K7M9P2/participants/alice` | `update` `{ username: 'Hacked' }` as `'bob'` | `PERMISSION_DENIED` |
| 9 | Client timestamp spoofing | `/rooms/K7M9P2` | `create` room with backdated `createdAt` | `PERMISSION_DENIED` |
| 10 | Update after ended or expired room | `/rooms/K7M9P2` | `update` `playback` when `status == 'ended'` or `expiresAt <= now` | `PERMISSION_DENIED` |
| 11 | Non-member queue read | `/rooms/K7M9P2/queue` | `list` without active participant doc | `PERMISSION_DENIED` |
| 12 | Queue identity spoofing | `/rooms/K7M9P2/queue/q1` | `create` with `addedByUid: 'alice'` as `'bob'` | `PERMISSION_DENIED` |
| 13 | Oversized ID / title poisoning | `/rooms/K7M9P2/queue/q2` | `create` with 500-char `title` or invalid ID chars | `PERMISSION_DENIED` |
| 14 | Active host disconnects listener | `/rooms/K7M9P2/participants/bob` | `delete` as active host | `ALLOWED` |
| 15 | Listener disconnects another listener | `/rooms/K7M9P2/participants/carol` | `delete` as `'bob'` (listener) | `PERMISSION_DENIED` |
| 16 | Disconnected user rejoins same UID | `/rooms/K7M9P2/participants/bob` | `create` with `role: 'listener'`, `isActive: true` | `ALLOWED` |
| 17 | Disconnected user reads/writes queue | `/rooms/K7M9P2/queue` | `get` / `list` / `create` as disconnected `'bob'` | `PERMISSION_DENIED` |
| 18 | Disconnected user deletes old queue item | `/rooms/K7M9P2/queue/bobItem` | `delete` as disconnected `'bob'` (`addedByUid == 'bob'`) | `PERMISSION_DENIED` |
| 19 | Voluntarily departed user deletes queue item | `/rooms/K7M9P2/queue/bobItem` | `delete` after self-deleting participant doc | `PERMISSION_DENIED` |
| 20 | Departed host performs host actions | `/rooms/K7M9P2` & subcollections | `update` playback/metadata/end, `delete` room/participant/queue as host with no participant doc | `PERMISSION_DENIED` |
| 21 | Original host rejoins | `/rooms/K7M9P2/participants/hostUid` | `create` with `role: 'host'`, `isActive: true` while `room.hostId == 'hostUid'` | `ALLOWED` |
| 22 | Atomic host transfer | `/rooms/K7M9P2` + both participants | Transaction updating `hostId`, `hostName`, `oldHost.role='listener'`, `newHost.role='host'` | `ALLOWED` |
| 23 | Partial host transfer (missing role swap) | `/rooms/K7M9P2` | Update `hostId`/`hostName` without updating both participant docs | `PERMISSION_DENIED` |
| 24 | Partial role swap (missing room update) | `/rooms/K7M9P2/participants/bob` | Update `role: 'host'` without updating `room.hostId` | `PERMISSION_DENIED` |
| 25 | Host transfer plus playback mutation | `/rooms/K7M9P2` + both participants | Transfer transaction also modifying `playback` | `PERMISSION_DENIED` |
| 26 | Former host uses host privileges after transfer | `/rooms/K7M9P2` & subcollections | Playback write, disconnect, queue update, or delete another user's item | `PERMISSION_DENIED` |
| 27 | Host transfer to inactive listener | `/rooms/K7M9P2` + both participants | Transfer targeting participant with `isActive: false` | `PERMISSION_DENIED` |
| 28 | Reused room code stale participant access | `/rooms/K7M9P2/queue` | Access using leftover participant doc where `joinedAt < room.createdAt` | `PERMISSION_DENIED` |
| 29 | Mutate `roomInstanceId` | `/rooms/K7M9P2` | `update` changing or removing `roomInstanceId` | `PERMISSION_DENIED` |
| 30 | Read or write legacy kick record | `/rooms/K7M9P2/kicks/bob` | `get` / `create` / `update` / `delete` | `PERMISSION_DENIED` |
| 31 | Current member deletes own queue item | `/rooms/K7M9P2/queue/bobItem` | `delete` as active member `'bob'` | `ALLOWED` |
| 32 | Active host deletes another's queue item | `/rooms/K7M9P2/queue/bobItem` | `delete` as active host | `ALLOWED` |
| 33 | Room creation with inactive/listener host doc | `/rooms/K7M9P2` + `/participants/hostUid` | `create` batch with `isActive: false` or `role: 'listener'` | `PERMISSION_DENIED` |
| 34 | Stale queue item read/list/update/delete on reused code | `/rooms/K7M9P2/queue/oldItem` | Access item with old or missing `roomInstanceId` inside a room with `roomInstanceId: 'inst2'` | `PERMISSION_DENIED` |
| 35 | Queue item created with wrong/missing `roomInstanceId` | `/rooms/K7M9P2/queue/qNew` | `create` with mismatched or omitted `roomInstanceId` in a room with `roomInstanceId: 'inst2'` | `PERMISSION_DENIED` |
| 36 | Queue item `roomInstanceId` mutation | `/rooms/K7M9P2/queue/qNew` | `update` modifying or removing `roomInstanceId` | `PERMISSION_DENIED` |
| 37 | Participant self-deactivation | `/rooms/K7M9P2/participants/bob` | `update` setting `isActive: false` | `PERMISSION_DENIED` |

## 3. Runtime Test Status

Firestore Emulator runtime tests (`@firebase/rules-unit-testing`) could not be executed in this container because Java (`java`) is not installed. The matrix above should be executed against the Firestore Emulator once a Java runtime is available.
