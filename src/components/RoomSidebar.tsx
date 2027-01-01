import { Check, Copy, Crown, Link2, LogOut, MoreHorizontal, Power, UserX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Participant, Room } from '../types/jamroom';
import {
  buildShareRoomUrl,
  formatRoomCodeDisplay,
  getInitials,
} from '../utils/roomCode';
import { formatExpiryRemaining, formatRelativeTime } from '../utils/validation';
import { BrandLogo } from './BrandLogo';

interface RoomSidebarProps {
  room: Room;
  participants: Participant[];
  currentUid: string;
  isHost: boolean;
  onCopy: (text: string, label: string) => Promise<boolean>;
  onLeave: () => void;
  onEndRoom: () => void;
  onRequestDisconnect?: (participant: Participant) => void;
  disconnectingUid?: string | null;
  onRequestTransferHost?: (participant: Participant) => void;
  transferringUid?: string | null;
  endingRoom: boolean;
  leavingRoom: boolean;
  compactMobile?: boolean;
}

export function RoomSidebar({
  room,
  participants,
  currentUid,
  isHost,
  onCopy,
  onLeave,
  onEndRoom,
  onRequestDisconnect,
  disconnectingUid = null,
  onRequestTransferHost,
  transferringUid = null,
  endingRoom,
  leavingRoom,
  compactMobile = false,
}: RoomSidebarProps) {
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [confirmHostLeave, setConfirmHostLeave] = useState(false);
  const [openMenuUid, setOpenMenuUid] = useState<string | null>(null);
  const codeTimerRef = useRef<number | null>(null);
  const linkTimerRef = useRef<number | null>(null);
  const menuContainerRef = useRef<HTMLUListElement | null>(null);
  const initialParticipantsLoadedRef = useRef(false);
  const seenParticipantUidsRef = useRef<Set<string>>(new Set());
  const [recentParticipantUids, setRecentParticipantUids] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const currentUids = new Set(participants.map((p) => p.uid));
    if (!initialParticipantsLoadedRef.current) {
      if (participants.length > 0) {
        initialParticipantsLoadedRef.current = true;
        seenParticipantUidsRef.current = currentUids;
      }
      return;
    }

    const joined: string[] = [];
    for (const uid of currentUids) {
      if (!seenParticipantUidsRef.current.has(uid)) {
        joined.push(uid);
      }
    }
    seenParticipantUidsRef.current = currentUids;

    if (joined.length === 0) return;
    setRecentParticipantUids((prev) => {
      const next = new Set(prev);
      for (const uid of joined) next.add(uid);
      return next;
    });
    const timer = window.setTimeout(() => {
      setRecentParticipantUids((prev) => {
        const next = new Set(prev);
        for (const uid of joined) next.delete(uid);
        return next;
      });
    }, 360);
    return () => window.clearTimeout(timer);
  }, [participants]);

  useEffect(() => {
    return () => {
      if (codeTimerRef.current !== null) window.clearTimeout(codeTimerRef.current);
      if (linkTimerRef.current !== null) window.clearTimeout(linkTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!openMenuUid) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target as Node)) {
        setOpenMenuUid(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenMenuUid(null);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenuUid]);

  const otherParticipantCount = participants.filter((p) => p.uid !== currentUid).length;

  useEffect(() => {
    if (!isHost || otherParticipantCount === 0) {
      setConfirmHostLeave(false);
    }
    if (!isHost) {
      setOpenMenuUid(null);
    }
  }, [isHost, otherParticipantCount]);

  const shareUrl = buildShareRoomUrl(room.code);
  const expiresAtMs = room.expiresAt?.toMillis?.() ?? 0;

  const handleCopyCode = async () => {
    const copied = await onCopy(room.code, 'Room code copied');
    if (!copied) {
      setCopiedCode(false);
      return;
    }
    setCopiedCode(true);
    if (codeTimerRef.current !== null) window.clearTimeout(codeTimerRef.current);
    codeTimerRef.current = window.setTimeout(() => setCopiedCode(false), 1800);
  };

  const handleCopyLink = async () => {
    const copied = await onCopy(shareUrl, 'Invite link copied');
    if (!copied) {
      setCopiedLink(false);
      return;
    }
    setCopiedLink(true);
    if (linkTimerRef.current !== null) window.clearTimeout(linkTimerRef.current);
    linkTimerRef.current = window.setTimeout(() => setCopiedLink(false), 1800);
  };

  const handleLeaveClick = () => {
    if (isHost && otherParticipantCount > 0) {
      setConfirmEnd(false);
      setConfirmHostLeave(true);
      return;
    }
    onLeave();
  };

  // Sort host first, then current user, then alphabetical
  const sortedParticipants = [...participants].sort((a, b) => {
    if (a.role === 'host' && b.role !== 'host') return -1;
    if (b.role === 'host' && a.role !== 'host') return 1;
    if (a.uid === currentUid && b.uid !== currentUid) return -1;
    if (b.uid === currentUid && a.uid !== currentUid) return 1;
    return a.username.localeCompare(b.username);
  });

  return (
    <div className="flex flex-col h-full">
      {!compactMobile && (
        <div className="px-5 h-14 flex items-center border-b border-[#232830] shrink-0">
          <BrandLogo size="sm" />
        </div>
      )}

      {/* Room Identity & Fused Recessed Room-Code Console Plate */}
      <div className={`${compactMobile ? 'py-2 pb-5 border-b border-[#232830]' : 'px-5 py-5 border-b border-[#232830]'} space-y-4`}>
        <div className="space-y-1">
          <p className="font-mono text-[11px] text-[#707884] tabular-nums">
            Session{expiresAtMs > 0 ? ` · ${formatExpiryRemaining(expiresAtMs)}` : ''}
          </p>
          <h2 className="font-display text-xl font-bold text-[#F5F6F3] leading-[1.15] tracking-[-0.025em] break-words">
            {room.name}
          </h2>
          <p className="text-xs text-[#A1A9B3]">
            Host <span className="text-[#F5F6F3] font-medium">{room.hostName}</span>
            {isHost ? ' · You' : ''}
          </p>
        </div>

        {/* Architectural Room Code Plate */}
        <div className="bg-[#060708] border border-[#232830] rounded-[2px] overflow-hidden">
          <div className="px-3.5 py-3 flex items-baseline justify-between gap-2">
            <span className="font-mono text-[11px] text-[#707884]">Code</span>
            <span className="font-mono text-[22px] font-medium tracking-[0.2em] text-[#C9F23D] tabular-nums leading-none">
              {formatRoomCodeDisplay(room.code)}
            </span>
          </div>
          <div className="grid grid-cols-2 divide-x divide-[#232830] border-t border-[#232830]">
            <button
              type="button"
              onClick={() => void handleCopyCode()}
              className="jamify-press min-h-[42px] md:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 hover:bg-[#15181E] text-xs font-medium text-[#F5F6F3] whitespace-nowrap"
            >
              {copiedCode ? (
                <Check className="w-3.5 h-3.5 text-[#C9F23D] jamify-pop" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-[#A1A9B3]" aria-hidden="true" />
              )}
              {copiedCode ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={() => void handleCopyLink()}
              className="jamify-press min-h-[42px] md:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 hover:bg-[#15181E] text-xs font-medium text-[#F5F6F3] whitespace-nowrap"
            >
              {copiedLink ? (
                <Check className="w-3.5 h-3.5 text-[#C9F23D] jamify-pop" aria-hidden="true" />
              ) : (
                <Link2 className="w-3.5 h-3.5 text-[#A1A9B3]" aria-hidden="true" />
              )}
              {copiedLink ? 'Copied' : 'Share'}
            </button>
          </div>
        </div>
      </div>

      {/* Ruled Live Participant Directory */}
      <div className={`${compactMobile ? 'py-5 pb-16' : 'px-5 py-5 pb-20 flex-1 min-h-0 overflow-y-auto'}`}>
        <div className="flex items-baseline justify-between mb-3 pb-2 border-b border-[#232830]">
          <h3 className="font-display text-sm font-medium text-[#F5F6F3]">Participants</h3>
          <span className="font-mono text-[11px] text-[#707884] tabular-nums">
            {String(sortedParticipants.length).padStart(2, '0')} in room
          </span>
        </div>

        {sortedParticipants.length === 0 ? (
          <p className="text-xs text-[#A1A9B3] py-4">
            Connecting to the live participant list...
          </p>
        ) : (
          <ul ref={menuContainerRef} className="divide-y divide-[#232830]/80">
            {sortedParticipants.map((participant) => {
              const isSelf = participant.uid === currentUid;
              const isParticipantHost = participant.role === 'host';
              const joinedMs = participant.joinedAt?.toMillis?.() ?? Date.now();
              const canManage = isHost && !isSelf && !isParticipantHost;
              const canTransfer = Boolean(canManage && onRequestTransferHost);
              const canDisconnect = Boolean(canManage && onRequestDisconnect);
              const hasMenu = canTransfer || canDisconnect;
              const isMenuOpen = openMenuUid === participant.uid;
              const isBeingDisconnected = disconnectingUid === participant.uid;
              const isBeingTransferred = transferringUid === participant.uid;
              const isBusy = isBeingDisconnected || isBeingTransferred;

              return (
                <li
                  key={participant.uid}
                  className={`relative py-3 flex items-center gap-3 min-w-0 ${
                    recentParticipantUids.has(participant.uid) ? 'jamify-row-in' : ''
                  }`}
                >
                  <div
                    className="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 text-[#060708]"
                    style={{ backgroundColor: participant.avatarColor || '#C9F23D' }}
                    aria-hidden="true"
                  >
                    {getInitials(participant.username)}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[13px] font-medium text-[#F5F6F3] truncate">
                        {participant.username}
                      </span>
                      {isParticipantHost && (
                        <Crown
                          className="w-3.5 h-3.5 text-[#C9F23D] shrink-0"
                          aria-label="Room Host"
                        />
                      )}
                    </div>
                    <p className="text-[11px] text-[#707884] truncate">
                      <span className={isParticipantHost ? 'text-[#C9F23D]' : 'text-[#A1A9B3]'}>
                        {isParticipantHost ? 'Host' : 'Listener'}
                      </span>
                      {isSelf ? ' · You' : ''}
                      <span className="text-[#343C47] mx-1" aria-hidden="true">·</span>
                      {formatRelativeTime(joinedMs)}
                    </p>
                  </div>

                  {hasMenu && (
                    <div className="relative shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label={`Manage ${participant.username}`}
                        aria-haspopup="menu"
                        aria-expanded={isMenuOpen}
                        onClick={() =>
                          setOpenMenuUid((prev) =>
                            prev === participant.uid ? null : participant.uid,
                          )
                        }
                        className="jamify-press w-10 h-10 md:w-8 md:h-8 flex items-center justify-center rounded-[2px] text-[#A1A9B3] hover:text-[#F5F6F3] hover:bg-[#1D2129] disabled:opacity-40"
                      >
                        <MoreHorizontal className="w-4 h-4" />
                      </button>

                      {isMenuOpen && (
                        <div
                          role="menu"
                          aria-label={`Actions for ${participant.username}`}
                          className="jamify-dialog absolute right-0 top-full mt-1 z-30 w-44 rounded-[2px] bg-[#15181E] border border-[#343C47] shadow-[0_18px_38px_rgba(0,0,0,0.75)] py-1"
                        >
                          {canTransfer && (
                            <button
                              type="button"
                              role="menuitem"
                              disabled={isBusy}
                              onClick={() => {
                                setOpenMenuUid(null);
                                onRequestTransferHost?.(participant);
                              }}
                              className="w-full min-h-[42px] md:min-h-[36px] px-3 py-1.5 flex items-center gap-2 text-xs font-medium text-[#F5F6F3] hover:bg-[#C9F23D]/10 hover:text-[#C9F23D] transition-colors whitespace-nowrap disabled:opacity-50"
                            >
                              <Crown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              {isBeingTransferred ? 'Transferring...' : 'Transfer host'}
                            </button>
                          )}
                          {canDisconnect && (
                            <button
                              type="button"
                              role="menuitem"
                              disabled={isBusy}
                              onClick={() => {
                                setOpenMenuUid(null);
                                onRequestDisconnect?.(participant);
                              }}
                              className="w-full min-h-[42px] md:min-h-[36px] px-3 py-1.5 flex items-center gap-2 text-xs font-medium text-[#F87171] hover:bg-[#F87171]/10 transition-colors whitespace-nowrap disabled:opacity-50"
                            >
                              <UserX className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              {isBeingDisconnected ? 'Disconnecting...' : 'Disconnect'}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Anchored Room Exit / End Actions */}
      <div className={`${compactMobile ? 'pt-4 border-t border-[#232830]' : 'px-5 py-4 border-t border-[#232830] bg-[#060708]/60'} space-y-2 shrink-0`}>
        {isHost && (
          confirmEnd ? (
            <div className="jamify-panel-in rounded-[2px] bg-[#1A1111] border border-[#5A2A2A] p-3 space-y-2.5">
              <p className="text-xs text-[#F5F6F3] leading-relaxed">
                End this room for everyone? This locks the session permanently.
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmEnd(false);
                    onEndRoom();
                  }}
                  disabled={endingRoom}
                  className="jamify-press flex-1 min-h-[40px] md:min-h-[34px] py-1.5 px-3 rounded-[2px] bg-[#F87171] text-[#060708] text-xs font-semibold hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
                >
                  {endingRoom ? 'Ending...' : 'Confirm end'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmEnd(false)}
                  className="jamify-press min-h-[40px] md:min-h-[34px] py-1.5 px-3 rounded-[2px] bg-[#15181E] border border-[#343C47] text-xs text-[#F5F6F3] hover:bg-[#1D2129] whitespace-nowrap"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setConfirmHostLeave(false);
                setConfirmEnd(true);
              }}
              className="jamify-press w-full min-h-[44px] md:min-h-[36px] inline-flex items-center justify-center gap-2 py-2 px-4 rounded-[2px] bg-[#15181E] hover:bg-[#1F1414] border border-[#232830] hover:border-[#5A2A2A] text-xs font-medium text-[#F87171] whitespace-nowrap"
            >
              <Power className="w-3.5 h-3.5" aria-hidden="true" />
              End room for everyone
            </button>
          )
        )}

        {confirmHostLeave ? (
          <div className="jamify-panel-in rounded-[2px] bg-[#17130D] border border-[#554220] p-3 space-y-2.5">
            <p className="text-xs text-[#F5F6F3] leading-relaxed">
              Other listeners are still here. Transferring host ownership first keeps playback controls active.
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmHostLeave(false);
                  onLeave();
                }}
                disabled={leavingRoom}
                className="jamify-press flex-1 min-h-[40px] md:min-h-[34px] py-1.5 px-3 rounded-[2px] bg-[#FBBF24] text-[#060708] text-xs font-semibold hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
              >
                {leavingRoom ? 'Leaving...' : 'Leave anyway'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmHostLeave(false)}
                className="jamify-press min-h-[40px] md:min-h-[34px] py-1.5 px-3 rounded-[2px] bg-[#15181E] border border-[#343C47] text-xs text-[#F5F6F3] hover:bg-[#1D2129] whitespace-nowrap"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={handleLeaveClick}
            disabled={leavingRoom}
            className="jamify-press w-full min-h-[44px] md:min-h-[36px] inline-flex items-center justify-center gap-2 py-2 px-4 rounded-[2px] border border-transparent hover:border-[#232830] hover:bg-[#15181E] text-xs font-medium text-[#A1A9B3] hover:text-[#F5F6F3] whitespace-nowrap disabled:opacity-50"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            {leavingRoom ? 'Leaving...' : 'Leave room'}
          </button>
        )}
      </div>
    </div>
  );
}
