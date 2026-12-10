import React, { useEffect, useImperativeHandle, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { LiveKitRoom, ParticipantTile, RoomAudioRenderer, TrackToggle, useMaybeTrackRefContext, useRoomContext, useTracks, type TrackReferenceOrPlaceholder } from "@livekit/components-react";
import "@livekit/components-styles";
import { RoomEvent, Track } from "livekit-client";
import { downsampleToPcm16k } from "./speech-capture";
import {
  CalendarDays,
  Copy,
  Eye,
  Languages,
  LoaderCircle,
  LockKeyhole,
  LogIn,
  LogOut,
  MessageSquareText,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  UserRound,
  Video
} from "lucide-react";
import "./style.css";

const API = import.meta.env.VITE_API_URL || "/api/v1";
const LIVEKIT_FALLBACK = import.meta.env.VITE_LIVEKIT_URL || "ws://localhost:7880";
const ACTIVE_ROOM_SESSION_KEY = "trans-meet.active-room-id";
const ROOM_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CHAT_DISPLAY_PARAGRAPH_LENGTH = 420;

function findChatDisplaySplit(text: string): number {
  const lowerBound = Math.floor(CHAT_DISPLAY_PARAGRAPH_LENGTH * 0.6);
  const upperBound = Math.min(CHAT_DISPLAY_PARAGRAPH_LENGTH, text.length);

  for (let index = upperBound - 1; index >= lowerBound; index -= 1) {
    const character = text[index];
    const nextCharacter = text[index + 1] ?? "";
    const isSentenceEnding = ".!?;:".includes(character) && /\s/.test(nextCharacter);
    const isCjkSentenceEnding = "。！？".includes(character);
    if (isSentenceEnding || isCjkSentenceEnding) {
      return index + 1;
    }
  }
  for (let index = upperBound - 1; index >= lowerBound; index -= 1) {
    const character = text[index];
    const nextCharacter = text[index + 1] ?? "";
    const isCommaWithSpace = character === "," && /\s/.test(nextCharacter);
    const isCjkClauseEnding = "，、".includes(character);
    if (isCommaWithSpace || isCjkClauseEnding) {
      return index + 1;
    }
  }
  for (let index = upperBound - 1; index >= lowerBound; index -= 1) {
    if (/\s/.test(text[index])) return index;
  }

  let splitAt = upperBound;
  const lastCodeUnit = text.charCodeAt(splitAt - 1);
  const nextCodeUnit = text.charCodeAt(splitAt);
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff && nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff) {
    splitAt -= 1;
  }
  return splitAt;
}

function formatChatTextForDisplay(text: string): string {
  const paragraphs: string[] = [];
  let remaining = text.trim();
  while (remaining.length > CHAT_DISPLAY_PARAGRAPH_LENGTH) {
    const splitAt = findChatDisplaySplit(remaining);
    paragraphs.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) paragraphs.push(remaining);
  return paragraphs.join("\n\n");
}

type User = { id: string; email: string; emailVerified: boolean; preferredLanguage?: string | null };
type RoomInfo = {
  id: string;
  code: string;
  name: string;
  roomSourceLanguage?: string;
  roomTargetLanguage?: string;
  realtimeEnabled?: boolean;
};
type MeetingHistoryRoom = {
  id: string;
  code: string;
  name: string;
  role: string;
  status: string;
  locked: boolean;
  roomSourceLanguage: string;
  roomTargetLanguage: string;
  closedAt: string | null;
  expiresAt: string;
  createdAt: string;
  lastMessageAt: string | null;
};
type RoomSpeechTranscript = {
  speakerId: string;
  audioSource: "microphone" | "system_audio";
  utteranceId: string;
  revision: number;
  sourceText: string;
  isFinal: boolean;
  createdAt: string;
  status: "recognizing" | "translating";
};
type RoomChatMessage = {
  messageId: string;
  senderId: string;
  audioSource?: "text" | "microphone" | "system_audio";
  sourceText: string;
  sourceLanguage?: string;
  targetLanguage?: string;
  translatedText?: string;
  translationStatus?: "pending" | "failed" | "complete" | "unavailable";
  createdAt: string;
};
type UserSession = { id: string; createdAt: string; lastSeenAt: string; expiresAt: string; isCurrent: boolean };
type TranslationRecord = { id: string; sourceLanguage: string | null; targetLanguage: string; sourceText: string; translatedText: string; provider: string; createdAt: string };
type ApiFailure = { error?: { code?: string; message?: string } };

type SpeechAudioSource = "microphone" | "system_audio";
type PreparedSpeechCapture = {
  track: MediaStreamTrack;
  context: AudioContext;
  socket?: WebSocket;
  sourceNode?: MediaStreamAudioSourceNode;
  processor?: ScriptProcessorNode;
  gain?: GainNode;
  intentionalClose?: boolean;
};

type RoomAudioCaptureHandle = {
  start: () => Promise<void>;
  stop: () => Promise<void>;
  prepareSpeech: (audioSource: SpeechAudioSource) => Promise<void>;
  startSpeech: (audioSource: SpeechAudioSource) => Promise<void>;
  stopSpeech: (audioSource: SpeechAudioSource, dispose?: boolean) => Promise<void>;
};

const RoomAudioCaptureBridge = React.forwardRef<RoomAudioCaptureHandle, {
  roomId: string;
  getEventTicket: (roomId: string) => Promise<string>;
  onEnded: () => void;
  onError: (error: unknown) => void;
}>(({ roomId, getEventTicket, onEnded, onError }, ref) => {
  const room = useRoomContext();
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const captureRef = useRef<MediaStream | null>(null);
  const speechCapturesRef = useRef(new Map<SpeechAudioSource, PreparedSpeechCapture>());
  const mountedRef = useRef(false);
  const trackEndedHandlerRef = useRef<(() => void) | null>(null);
  const onEndedRef = useRef(onEnded);
  const onErrorRef = useRef(onError);
  onEndedRef.current = onEnded;
  onErrorRef.current = onError;

  const getSpeechTrack = (audioSource: SpeechAudioSource) => {
    if (audioSource === "system_audio") return trackRef.current;
    return room.localParticipant.getTrackPublication(Track.Source.Microphone)
      ?.track?.mediaStreamTrack || null;
  };

  const stopSpeech = async (audioSource: SpeechAudioSource, dispose = true) => {
    const capture = speechCapturesRef.current.get(audioSource);
    if (!capture) return;
    if (capture.processor) {
      capture.processor.onaudioprocess = null;
      capture.processor.disconnect();
      capture.processor = undefined;
    }
    capture.sourceNode?.disconnect();
    capture.sourceNode = undefined;
    capture.gain?.disconnect();
    capture.gain = undefined;
    if (capture.socket) {
      const socket = capture.socket;
      capture.socket = undefined;
      capture.intentionalClose = true;
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "stop" }));
      }
      socket.close();
    }
    if (dispose) {
      speechCapturesRef.current.delete(audioSource);
      if (capture.context.state !== "closed") await capture.context.close();
    }
  };

  const prepareSpeech = async (audioSource: SpeechAudioSource) => {
    const track = getSpeechTrack(audioSource);
    if (!track || track.readyState !== "live") {
      throw new Error(audioSource === "microphone"
        ? "Mic chưa sẵn sàng để nhận dạng giọng nói."
        : "Âm thanh hệ thống chưa sẵn sàng để nhận dạng.");
    }
    const existing = speechCapturesRef.current.get(audioSource);
    if (existing?.track === track && existing.context.state !== "closed") {
      await existing.context.resume();
      return;
    }
    await stopSpeech(audioSource);
    let context: AudioContext;
    try {
      context = new AudioContext({ sampleRate: 16_000 });
    } catch {
      context = new AudioContext();
    }
    try {
      await context.resume();
      if (context.state !== "running") throw new Error("AudioContext did not start.");
      speechCapturesRef.current.set(audioSource, { track, context });
    } catch (error) {
      await context.close();
      throw error;
    }
  };

  const startSpeech = async (audioSource: SpeechAudioSource) => {
    let capture = speechCapturesRef.current.get(audioSource);
    if (!capture || capture.track !== getSpeechTrack(audioSource) || capture.context.state === "closed") {
      await prepareSpeech(audioSource);
      capture = speechCapturesRef.current.get(audioSource);
    }
    if (!capture) throw new Error("Audio capture could not be prepared.");
    if (capture.socket?.readyState === WebSocket.OPEN) return;
    await capture.context.resume();
    if (capture.context.state !== "running") {
      throw new Error("Trình duyệt không thể tiếp tục xử lý âm thanh.");
    }

    const ticket = await getEventTicket(roomId);
    const websocketBase = new URL(API, window.location.origin);
    websocketBase.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const speechPath = `${websocketBase.pathname.replace(/\/$/, "")}/rooms/${encodeURIComponent(roomId)}/speech`;
    const socket = new WebSocket(
      `${websocketBase.origin}${speechPath}`,
      ["trans-meet", `trans-meet-ticket.${ticket}`]
    );
    socket.binaryType = "arraybuffer";
    capture.socket = socket;
    capture.intentionalClose = false;

    let ready = false;
    let readySettled = false;
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const readyPromise = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const readyTimer = window.setTimeout(() => {
      if (!readySettled) rejectReady(new Error("Speech connection timed out."));
    }, 20_000);
    socket.onopen = () => {
      socket.send(JSON.stringify({ type: "start", audioSource }));
    };
    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      try {
        const response = JSON.parse(event.data) as { type?: string; code?: string };
        if (response.type === "speech-ready" && !readySettled) {
          ready = true;
          readySettled = true;
          resolveReady();
        } else if (response.type === "speech-error") {
          const error = new Error(response.code === "PROVIDER_NOT_CONFIGURED"
            ? "Gemini chưa được cấu hình để nhận dạng giọng nói."
            : "Không thể kết nối dịch vụ nhận dạng giọng nói.");
          if (!readySettled) {
            readySettled = true;
            rejectReady(error);
          } else {
            onErrorRef.current(error);
          }
        }
      } catch {
        onErrorRef.current(new Error("Không thể đọc trạng thái kết nối nhận dạng giọng nói."));
      }
    };
    socket.onerror = () => {
      const error = new Error("Không thể kết nối WebSocket nhận dạng giọng nói.");
      if (!readySettled) {
        readySettled = true;
        rejectReady(error);
      } else if (!capture.intentionalClose) {
        onErrorRef.current(error);
      }
    };
    socket.onclose = () => {
      if (!readySettled) {
        readySettled = true;
        rejectReady(new Error("Kết nối nhận dạng giọng nói đã đóng."));
      } else if (ready && !capture.intentionalClose) {
        onErrorRef.current(new Error("Kết nối nhận dạng giọng nói đã đóng."));
      }
    };

    try {
      await readyPromise;
    } catch (error) {
      capture.socket = undefined;
      capture.intentionalClose = true;
      socket.close();
      throw error;
    } finally {
      window.clearTimeout(readyTimer);
    }

    const sourceNode = capture.context.createMediaStreamSource(new MediaStream([capture.track]));
    const processor = capture.context.createScriptProcessor(4096, 1, 1);
    const gain = capture.context.createGain();
    gain.gain.value = 0;
    processor.onaudioprocess = (audioEvent) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > 128_000) {
        const error = new Error("Mạng không thể theo kịp luồng âm thanh nhận dạng.");
        onErrorRef.current(error);
        void stopSpeech(audioSource).catch((stopError: unknown) => onErrorRef.current(stopError));
        return;
      }
      try {
        const channels = Array.from(
          { length: audioEvent.inputBuffer.numberOfChannels },
          (_, index) => audioEvent.inputBuffer.getChannelData(index)
        );
        const pcm = downsampleToPcm16k(channels, capture.context.sampleRate);
        if (pcm.length > 0) socket.send(pcm);
      } catch (error) {
        onErrorRef.current(error);
        void stopSpeech(audioSource).catch((stopError: unknown) => onErrorRef.current(stopError));
      }
    };
    sourceNode.connect(processor);
    processor.connect(gain);
    gain.connect(capture.context.destination);
    capture.sourceNode = sourceNode;
    capture.processor = processor;
    capture.gain = gain;
  };

  const stop = async (notify = false) => {
    await stopSpeech("system_audio");
    const track = trackRef.current;
    const capture = captureRef.current;
    if (!track && !capture) return;
    trackRef.current = null;
    captureRef.current = null;
    if (trackEndedHandlerRef.current) {
      track?.removeEventListener("ended", trackEndedHandlerRef.current);
      trackEndedHandlerRef.current = null;
    }
    let unpublishError: unknown;
    try {
      if (track) await room.localParticipant.unpublishTrack(track, true);
    } catch (error) {
      unpublishError = error;
    } finally {
      if (capture) capture.getTracks().forEach((captureTrack) => captureTrack.stop());
      else track?.stop();
      if (notify) onEndedRef.current();
    }
    if (unpublishError) throw unpublishError;
  };

  useImperativeHandle(ref, () => ({
    start: async () => {
      if (trackRef.current) return;
      if (!navigator.mediaDevices.getDisplayMedia) {
        throw new Error("Trình duyệt này không hỗ trợ lấy âm thanh hệ thống.");
      }
      const capture = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      if (!mountedRef.current) {
        capture.getTracks().forEach((track) => track.stop());
        throw new Error("Cuộc gọi đã kết thúc trước khi bắt đầu chia sẻ âm thanh.");
      }
      const audioTrack = capture.getAudioTracks()[0];
      if (!audioTrack) {
        capture.getTracks().forEach((track) => track.stop());
        throw new Error("Không lấy được audio. Hãy chọn tab/cửa sổ có âm thanh và cho phép chia sẻ audio.");
      }
      try {
        await room.localParticipant.publishTrack(audioTrack, {
          name: "system-audio",
          source: Track.Source.ScreenShareAudio
        });
        if (!mountedRef.current || audioTrack.readyState === "ended") {
          await room.localParticipant.unpublishTrack(audioTrack, true);
          audioTrack.stop();
          throw new Error("Không thể bắt đầu chia sẻ âm thanh hệ thống.");
        }
        trackRef.current = audioTrack;
        captureRef.current = capture;
        const handleEnded = () => {
          void stop(true).catch((error: unknown) => onErrorRef.current(error));
        };
        trackEndedHandlerRef.current = handleEnded;
        audioTrack.addEventListener("ended", handleEnded);
      } catch (error) {
        capture.getTracks().forEach((track) => track.stop());
        throw error;
      }
    },
    stop: () => stop(),
    prepareSpeech,
    startSpeech,
    stopSpeech
  }), [room, roomId, getEventTicket]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void Promise.all([
        stop().catch((error: unknown) => onErrorRef.current(error)),
        stopSpeech("microphone").catch((error: unknown) => onErrorRef.current(error))
      ]);
    };
  }, [room, roomId]);

  return null;
});

function MeetingMediaStage() {
  const tracks = useTracks([
    { source: Track.Source.Camera, withPlaceholder: true },
    { source: Track.Source.ScreenShare, withPlaceholder: false }
  ], { updateOnlyOn: [RoomEvent.ActiveSpeakersChanged], onlySubscribed: false })
    .filter((track) => !track.participant.isAgent);
  const [focusedTrackKey, setFocusedTrackKey] = useState<string | null>(null);
  const focusedTrack = tracks.find((track) => participantTrackKey(track) === focusedTrackKey);
  const otherTracks = focusedTrack
    ? tracks.filter((track) => participantTrackKey(track) !== focusedTrackKey)
    : [];

  useEffect(() => {
    if (focusedTrackKey && !focusedTrack) setFocusedTrackKey(null);
  }, [focusedTrack, focusedTrackKey]);

  return (
    <div className={`meeting-media-stage${focusedTrack ? " has-focus" : ""}`}>
      {focusedTrack ? <div className="meeting-focused-layout">
        <MeetingParticipantTile
          trackRef={focusedTrack}
          focused
          onFocus={() => setFocusedTrackKey(null)}
        />
        {otherTracks.length > 0 && <div className="meeting-participant-strip" aria-label="Những người tham gia khác">
          {otherTracks.map((track) =>
            <MeetingParticipantTile
              key={participantTrackKey(track)}
              trackRef={track}
              onFocus={(selectedTrack) => setFocusedTrackKey(participantTrackKey(selectedTrack))}
            />
          )}
        </div>}
      </div> : <div className="meeting-participant-grid">
        {tracks.map((track) =>
          <MeetingParticipantTile
            key={participantTrackKey(track)}
            trackRef={track}
            onFocus={(selectedTrack) => setFocusedTrackKey(participantTrackKey(selectedTrack))}
          />
        )}
      </div>}
      <RoomAudioRenderer />
    </div>
  );
}

function participantTrackKey(track: TrackReferenceOrPlaceholder) {
  return `${track.participant.identity}:${track.source}`;
}

function MeetingParticipantTile({
  trackRef: explicitTrackRef,
  focused = false,
  onFocus
}: {
  trackRef?: TrackReferenceOrPlaceholder;
  focused?: boolean;
  onFocus: (track: TrackReferenceOrPlaceholder) => void;
}) {
  const contextTrackRef = useMaybeTrackRefContext();
  const trackRef = explicitTrackRef || contextTrackRef;
  if (!trackRef) return null;

  const participantName = trackRef.participant.name || trackRef.participant.identity;
  return (
    <div className="meeting-participant-tile">
      <ParticipantTile trackRef={trackRef} />
      <button
        type="button"
        className="meeting-participant-focus"
        aria-label={focused ? `Thu nhỏ ${participantName}` : `Phóng lớn ${participantName}`}
        title={focused ? "Trở lại chế độ xem lưới" : `Phóng lớn ${participantName}`}
        aria-pressed={focused}
        onClick={() => onFocus(trackRef)}
      >{focused ? "⤢" : "⛶"}</button>
    </div>
  );
}

function MeetingMediaControls({
  onCameraChange,
  onChat,
  onLeave,
  onMicrophoneError,
  onMicrophoneChange
}: {
  onCameraChange: (enabled: boolean) => void;
  onChat: () => void;
  onLeave: () => void;
  onMicrophoneError: (error: Error) => void;
  onMicrophoneChange: (enabled: boolean) => void;
}) {
  const [screenShareEnabled, setScreenShareEnabled] = useState(false);

  return (
    <div className="meeting-call-controls" aria-label="Điều khiển cuộc gọi">
      <TrackToggle
        source={Track.Source.Microphone}
        showIcon={false}
        className="meeting-call-control"
        onChange={onMicrophoneChange}
        onDeviceError={onMicrophoneError}
        aria-label="Bật hoặc tắt mic"
        title="Bật hoặc tắt mic"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="9" y="3" width="6" height="12" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v3m-4 0h8" />
        </svg>
        <span>Mic</span>
      </TrackToggle>
      <TrackToggle
        source={Track.Source.Camera}
        showIcon={false}
        className="meeting-call-control"
        onChange={onCameraChange}
        aria-label="Bật hoặc tắt camera"
        title="Bật hoặc tắt camera"
      ><span aria-hidden="true">▣</span><span>Camera</span></TrackToggle>
      <TrackToggle
        source={Track.Source.ScreenShare}
        captureOptions={{ audio: true, selfBrowserSurface: "include" }}
        showIcon={false}
        className="meeting-call-control"
        onChange={setScreenShareEnabled}
        aria-label="Chia sẻ màn hình"
        title={screenShareEnabled ? "Dừng chia sẻ màn hình" : "Chia sẻ màn hình"}
      ><span aria-hidden="true">⇧</span><span>{screenShareEnabled ? "Dừng" : "Chia sẻ"}</span></TrackToggle>
      <button type="button" className="meeting-call-control" onClick={onChat} aria-label="Mở chat" title="Mở chat">
        <span aria-hidden="true">▤</span><span>Chat</span>
      </button>
      <button type="button" className="meeting-call-control leave" onClick={onLeave} aria-label="Rời phòng" title="Rời phòng">
        <span aria-hidden="true">↪</span><span>Rời phòng</span>
      </button>
    </div>
  );
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [csrf, setCsrf] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState("translate");
  const [input, setInput] = useState("");
  const [sourceLanguage, setSourceLanguage] = useState("auto");
  const [targetLanguage, setTargetLanguage] = useState("vi");
  const [translated, setTranslated] = useState("");
  const [saveHistory, setSaveHistory] = useState(false);
  const [roomName, setRoomName] = useState("Cuộc họp");
  const [roomCreateSourceLanguage, setRoomCreateSourceLanguage] = useState("vi");
  const [roomCreateTargetLanguage, setRoomCreateTargetLanguage] = useState("ja");
  const [roomCreatePassword, setRoomCreatePassword] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [roomInviteToken, setRoomInviteToken] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("invite") || "");
  const [roomPassword, setRoomPassword] = useState("");
  const [roomCreating, setRoomCreating] = useState(false);
  const [room, setRoom] = useState<RoomInfo | null>(null);
  const [roomNameDraft, setRoomNameDraft] = useState("");
  const [roomNameSaving, setRoomNameSaving] = useState(false);
  const [meetingHistoryRooms, setMeetingHistoryRooms] = useState<MeetingHistoryRoom[]>([]);
  const [meetingHistoryLoading, setMeetingHistoryLoading] = useState(false);
  const [meetingHistorySearch, setMeetingHistorySearch] = useState("");
  const [meetingHistoryFilter, setMeetingHistoryFilter] = useState<"all" | "active" | "ended">("all");
  const [meetingHistorySort, setMeetingHistorySort] = useState<"newest" | "oldest">("newest");
  const [deletingRoomId, setDeletingRoomId] = useState<string | null>(null);
  const [roomDeleteTargetId, setRoomDeleteTargetId] = useState<string | null>(null);
  const [roomJoining, setRoomJoining] = useState(false);
  const [roomHistoryRoom, setRoomHistoryRoom] = useState<MeetingHistoryRoom | null>(null);
  const [roomHistoryMessages, setRoomHistoryMessages] = useState<RoomChatMessage[]>([]);
  const [roomHistoryHasMore, setRoomHistoryHasMore] = useState(false);
  const [roomHistoryLoading, setRoomHistoryLoading] = useState(false);
  const [roomToken, setRoomToken] = useState("");
  const [roomUrl, setRoomUrl] = useState(LIVEKIT_FALLBACK);
  const [isRoomHost, setIsRoomHost] = useState(false);
  const [roomLocked, setRoomLocked] = useState(false);
  const [sttConsent, setSttConsent] = useState(false);
  const [systemAudioConsent, setSystemAudioConsent] = useState(false);
  const [systemAudioSaving, setSystemAudioSaving] = useState(false);
  const [speechToggleSaving, setSpeechToggleSaving] = useState(false);
  const [meetingSourceLanguage, setMeetingSourceLanguage] = useState("auto");
  const [meetingTargetLanguage, setMeetingTargetLanguage] = useState("en");
  const [languagePreferenceDialogOpen, setLanguagePreferenceDialogOpen] = useState(false);
  const [languagePreferenceDraft, setLanguagePreferenceDraft] = useState("");
  const [languagePreferenceSaving, setLanguagePreferenceSaving] = useState(false);
  const [pendingLanguageRoomId, setPendingLanguageRoomId] = useState<string | null>(null);
  const [roomSpeechTranscripts, setRoomSpeechTranscripts] = useState<RoomSpeechTranscript[]>([]);
  const [roomChat, setRoomChat] = useState<RoomChatMessage[]>([]);
  const [roomChatHasMore, setRoomChatHasMore] = useState(false);
  const [roomChatLoadingOlder, setRoomChatLoadingOlder] = useState(false);
  const [roomChatStatus, setRoomChatStatus] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const [chatReconnectAttempt, setChatReconnectAttempt] = useState(0);
  const [chatDraft, setChatDraft] = useState("");
  const [chatSending, setChatSending] = useState(false);
  const [roomSettingsOpen, setRoomSettingsOpen] = useState(false);
  const [languageSaving, setLanguageSaving] = useState(false);
  const [microphoneEnabled, setMicrophoneEnabled] = useState(false);
  const [callConnected, setCallConnected] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [mediaConnecting, setMediaConnecting] = useState(false);
  const [showLiveKit, setShowLiveKit] = useState(true);
  const [showRoomChat, setShowRoomChat] = useState(true);
  const [meetingChatWidth, setMeetingChatWidth] = useState(35);
  const [meetingVideoHeight, setMeetingVideoHeight] = useState(42);
  const [isNarrowMeetingLayout, setIsNarrowMeetingLayout] = useState(() => window.matchMedia("(max-width: 620px)").matches);
  const [isResizingMeetingPanels, setIsResizingMeetingPanels] = useState(false);
  const [realtimeAvailable, setRealtimeAvailable] = useState(false);
  const [waitingRoomId, setWaitingRoomId] = useState("");
  const [pendingMembers, setPendingMembers] = useState<Array<{ userId: string; joinedAt: string }>>([]);
  const [lobbyDecisionUserId, setLobbyDecisionUserId] = useState<string | null>(null);
  const [dismissedLobbyMemberIds, setDismissedLobbyMemberIds] = useState<string[]>([]);
  const [roomMembers, setRoomMembers] = useState<Array<{ userId: string; role: string }>>([]);
  const [inviteLink, setInviteLink] = useState("");
  const [sourceLanguages, setSourceLanguages] = useState<Array<{ code: string; name: string }>>([]);
  const [targetLanguages, setTargetLanguages] = useState<Array<{ code: string; name: string }>>([]);
  const [translationProvider, setTranslationProvider] = useState("gemini");
  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [history, setHistory] = useState<TranslationRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [accountPassword, setAccountPassword] = useState("");
  const roomChatFeedRef = useRef<HTMLDivElement | null>(null);
  const chatUserScrolledUpRef = useRef(false);
  const chatPrependPositionRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const chatComposerRef = useRef<HTMLTextAreaElement | null>(null);
  const systemAudioCaptureRef = useRef<RoomAudioCaptureHandle | null>(null);
  const sttConsentRef = useRef(sttConsent);
  const systemAudioConsentRef = useRef(systemAudioConsent);
  const microphoneEnabledRef = useRef(microphoneEnabled);
  const callConnectedRef = useRef(callConnected);
  sttConsentRef.current = sttConsent;
  systemAudioConsentRef.current = systemAudioConsent;
  microphoneEnabledRef.current = microphoneEnabled;
  callConnectedRef.current = callConnected;
  const meetingResizeRef = useRef<{ pointerId: number; axis: "x" | "y"; bounds: DOMRect } | null>(null);
  const chatSendingRef = useRef(false);
  const csrfRefreshRef = useRef<Promise<string> | null>(null);
  const roomCreationInFlightRef = useRef(false);
  const sessionRestoreStartedRef = useRef(false);
  const chatReconnectTimerRef = useRef<number | undefined>(undefined);
  const noticeTimerRef = useRef<number | undefined>(undefined);
  const lobbyPopupTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!message) {
      if (noticeTimerRef.current !== undefined) window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = undefined;
      return;
    }
    if (noticeTimerRef.current !== undefined) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setMessage(""), 5000);
    return () => {
      if (noticeTimerRef.current !== undefined) window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = undefined;
    };
  }, [message]);

  useEffect(() => {
    if (!isRoomHost || roomSettingsOpen) return;
    const visibleMembers = pendingMembers.filter((member) =>
      !dismissedLobbyMemberIds.includes(member.userId)
    );
    if (visibleMembers.length === 0) return;
    if (lobbyPopupTimerRef.current !== undefined) window.clearTimeout(lobbyPopupTimerRef.current);
    lobbyPopupTimerRef.current = window.setTimeout(() => {
      setDismissedLobbyMemberIds((current) => [
        ...new Set([...current, ...visibleMembers.map((member) => member.userId)])
      ]);
    }, 12000);
    return () => {
      if (lobbyPopupTimerRef.current !== undefined) window.clearTimeout(lobbyPopupTimerRef.current);
      lobbyPopupTimerRef.current = undefined;
    };
  }, [isRoomHost, pendingMembers, roomSettingsOpen, dismissedLobbyMemberIds]);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(max-width: 620px)");
    const updateLayout = () => setIsNarrowMeetingLayout(mediaQuery.matches);
    updateLayout();
    mediaQuery.addEventListener("change", updateLayout);
    return () => mediaQuery.removeEventListener("change", updateLayout);
  }, []);

  useEffect(() => {
    if (page === "rooms" && user) void loadMeetingHistoryRooms();
  }, [page, user?.id]);

  async function refreshCsrfToken(): Promise<string> {
    if (!csrfRefreshRef.current) {
      csrfRefreshRef.current = (async () => {
        const response = await fetch(`${API}/auth/csrf`, { credentials: "include" });
        const data = await response.json().catch(() => ({})) as { csrfToken?: string; error?: { message?: string } };
        if (!response.ok || !data.csrfToken) {
          throw new Error(data.error?.message || `Unable to refresh CSRF token (${response.status})`);
        }
        setCsrf(data.csrfToken);
        return data.csrfToken;
      })();
    }

    const pendingRefresh = csrfRefreshRef.current;
    try {
      return await pendingRefresh;
    } finally {
      if (csrfRefreshRef.current === pendingRefresh) csrfRefreshRef.current = null;
    }
  }

  async function loadMeetingHistoryRooms() {
    setMeetingHistoryLoading(true);
    try {
      const data = await request<{ rooms: MeetingHistoryRoom[] }>("/rooms");
      setMeetingHistoryRooms(data.rooms);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể tải danh sách phòng họp.");
    } finally {
      setMeetingHistoryLoading(false);
    }
  }

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const method = (init.method || "GET").toUpperCase();
    const mutating = ["POST", "PATCH", "DELETE", "PUT"].includes(method);
    const send = (token: string) => {
      const headers = new Headers(init.headers);
      if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
      if (mutating && token) headers.set("X-CSRF-Token", token);
      return fetch(`${API}${path}`, {
        ...init,
        headers,
        credentials: "include"
      });
    };
    const readResponse = async (response: Response) =>
      (await response.json().catch(() => ({}))) as T & ApiFailure;

    let response = await send(csrf);
    let data = await readResponse(response);
    if (
      !response.ok &&
      mutating &&
      data.error?.code === "FORBIDDEN" &&
      data.error.message === "CSRF token is missing or invalid."
    ) {
      response = await send(await refreshCsrfToken());
      data = await readResponse(response);
    }

    if (!response.ok) throw new Error(data.error?.message || `Request failed (${response.status})`);
    return data;
  }

  async function getRoomEventTicket(roomId: string): Promise<string> {
    const result = await request<{ ticket: string }>(`/rooms/${roomId}/events-ticket`, { method: "POST" });
    return result.ticket;
  }

  async function refreshSession() {
    if (sessionRestoreStartedRef.current) return;
    sessionRestoreStartedRef.current = true;
    try {
      const { user: current } = await request<{ user: User }>("/auth/me");
      setUser(current);
      const token = await request<{ csrfToken: string }>("/auth/csrf");
      setCsrf(token.csrfToken);
      const activeRoomId = window.sessionStorage.getItem(ACTIVE_ROOM_SESSION_KEY);
      if (activeRoomId && ROOM_ID_PATTERN.test(activeRoomId)) {
        await enterRoom(activeRoomId);
      } else if (activeRoomId) {
        window.sessionStorage.removeItem(ACTIVE_ROOM_SESSION_KEY);
      }
    } catch {
      setUser(null);
    }
  }

  useEffect(() => {
    void refreshSession();
    void request<{
      provider: string;
      sourceLanguages: Array<{ code: string; name: string }>;
      targetLanguages: Array<{ code: string; name: string }>;
      autoDetect: boolean;
    }>("/translations/capabilities")
      .then((result) => {
        setSourceLanguages(result.sourceLanguages);
        setTargetLanguages(result.targetLanguages);
        setTranslationProvider(result.provider);
        setSourceLanguage((current) =>
          result.sourceLanguages.some((language) => language.code === current)
            ? current
            : result.autoDetect
              ? "auto"
              : result.sourceLanguages[0]?.code || ""
        );
        setTargetLanguage((current) =>
          result.targetLanguages.some((language) => language.code === current)
            ? current
            : result.targetLanguages[0]?.code || ""
        );
      })
      .catch((error) => setMessage(error instanceof Error ? error.message : "Không thể tải cấu hình dịch."));
  }, []);

  useEffect(() => {
    if (!waitingRoomId) return;
    const timer = window.setInterval(() => {
      void request<{ status: string }>(`/rooms/${waitingRoomId}/membership`)
        .then((membership) => {
          if (membership.status === "approved") {
            window.clearInterval(timer);
            setWaitingRoomId("");
            void enterRoom(waitingRoomId);
          } else if (membership.status === "rejected" || membership.status === "kicked" || membership.status === "left") {
            window.clearInterval(timer);
            setWaitingRoomId("");
            setMessage("Yêu cầu tham gia phòng đã bị từ chối.");
          }
        })
        .catch(() => {
          window.clearInterval(timer);
          setWaitingRoomId("");
          setMessage("Không thể kiểm tra trạng thái yêu cầu tham gia.");
        });
    }, 2500);
    return () => window.clearInterval(timer);
  }, [waitingRoomId]);

  useEffect(() => {
    if (page !== "meeting" || !room) return;
    setRoomChatStatus("connecting");
    let active = true;
    let ready = false;
    let timedOut = false;
    let reconnectScheduled = false;
    let socket: WebSocket | null = null;
    let heartbeatTimer: number | undefined;
    const websocketBase = new URL(API, window.location.origin);
    websocketBase.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const scheduleReconnect = () => {
      if (!active || reconnectScheduled) return;
      reconnectScheduled = true;
      const delay = Math.min(1_000 * (2 ** Math.min(chatReconnectAttempt, 4)), 15_000);
      chatReconnectTimerRef.current = window.setTimeout(() => {
        if (active) setChatReconnectAttempt((attempt) => attempt + 1);
      }, delay);
    };
    const readyTimeout = window.setTimeout(() => {
      if (!active || ready) return;
      timedOut = true;
      setRoomChatStatus("disconnected");
      setMessage("Chat chưa kết nối được. Kiểm tra mạng hoặc bấm Thử lại.");
      socket?.close();
      scheduleReconnect();
    }, 10_000);
    void request<{ ticket: string }>(`/rooms/${room.id}/events-ticket`, { method: "POST" })
      .then(({ ticket }) => {
        if (!active || timedOut) return;
        socket = new WebSocket(
          `${websocketBase.origin}${websocketBase.pathname.replace(/\/$/, "")}/rooms/${room.id}/events`,
          ["trans-meet", `trans-meet-ticket.${ticket}`]
        );
        socket.onopen = () => {
          heartbeatTimer = window.setInterval(() => {
            if (socket?.readyState === WebSocket.OPEN) socket.send("ping");
          }, 20_000);
        };
        socket.onmessage = (messageEvent) => {
          if (!active) return;
          if (messageEvent.data === "pong") return;
          try {
            const event = JSON.parse(messageEvent.data) as Record<string, unknown> & { type?: string; code?: string };
            if (event.type === "member-kicked") {
              void leaveRoom(true);
              setMessage("Bạn đã bị host đưa khỏi phòng họp.");
              return;
            }
            if (event.type === "room-closed" || event.type === "room-deleted") {
              void leaveRoom(true);
              setMessage(event.type === "room-deleted"
                ? "Phòng họp đã bị xóa; nội dung phòng không còn khả dụng."
                : "Phòng họp đã kết thúc. Bạn có thể xem lại nội dung trong danh sách phòng.");
              return;
            }
            if (event.type === "room-ready") {
              ready = true;
              window.clearTimeout(readyTimeout);
              setRoomChatStatus("connected");
              setMessage("");
              return;
            }
            if (event.type === "realtime-enabled" || event.type === "realtime-disabled") {
              const realtimeEnabled = event.type === "realtime-enabled";
              setRoom((current) => current ? { ...current, realtimeEnabled } : current);
              const capture = systemAudioCaptureRef.current;
              if (!realtimeEnabled) {
                setRoomSpeechTranscripts([]);
                void capture?.stopSpeech("microphone", false);
                void capture?.stopSpeech("system_audio", false);
              } else if (callConnectedRef.current) {
                if (sttConsentRef.current && microphoneEnabledRef.current) {
                  void capture?.startSpeech("microphone").catch((error: unknown) =>
                    setMessage(error instanceof Error ? error.message : "Không thể khôi phục nhận dạng mic."));
                }
                if (systemAudioConsentRef.current) {
                  void capture?.startSpeech("system_audio").catch((error: unknown) =>
                    setMessage(error instanceof Error ? error.message : "Không thể khôi phục nhận dạng âm thanh hệ thống."));
                }
              }
              return;
            }
            if (event.type === "speech-error") {
              if (typeof event.utteranceId === "string") {
                setRoomSpeechTranscripts((current) =>
                  current.filter((item) => item.utteranceId !== event.utteranceId)
                );
              } else if (typeof event.speakerId === "string") {
                setRoomSpeechTranscripts((current) =>
                  current.filter((item) => item.speakerId !== event.speakerId)
                );
              }
              if (event.speakerId === user?.id) {
                setMessage(event.code === "PROVIDER_NOT_CONFIGURED"
                  ? "Chưa cấu hình dịch vụ cần thiết để gửi tin nhắn giọng nói."
                  : "Không thể gửi tin nhắn nhận dạng giọng nói. Hãy thử nhắn lại bằng văn bản.");
              }
              return;
            }
            if (
              event.type === "chat-message" &&
              typeof event.messageId === "string" &&
              typeof event.senderId === "string" &&
              typeof event.sourceText === "string" &&
              typeof event.targetLanguage === "string" &&
              typeof event.translatedText === "string" &&
              typeof event.createdAt === "string"
            ) {
              const chatMessage: RoomChatMessage = {
                messageId: event.messageId,
                senderId: event.senderId,
                audioSource: event.audioSource === "microphone" || event.audioSource === "system_audio"
                  ? event.audioSource
                  : "text",
                sourceText: event.sourceText,
                sourceLanguage: typeof event.sourceLanguage === "string" ? event.sourceLanguage : undefined,
                targetLanguage: event.targetLanguage,
                translatedText: event.translatedText,
                translationStatus: "complete",
                createdAt: event.createdAt
              };
              if (typeof event.utteranceId === "string") {
                setRoomSpeechTranscripts((current) =>
                  current.filter((item) => item.utteranceId !== event.utteranceId)
                );
              }
              setRoomChat((current) => current.some((item) => item.messageId === chatMessage.messageId)
                ? current
                : [...current.slice(-99), chatMessage]);
              return;
            }
            if (
              event.type === "speech-transcript" &&
              typeof event.speakerId === "string" &&
              typeof event.utteranceId === "string" &&
              typeof event.revision === "number" &&
              Number.isInteger(event.revision) &&
              typeof event.sourceText === "string" &&
              typeof event.isFinal === "boolean" &&
              typeof event.createdAt === "string"
            ) {
              const transcript: RoomSpeechTranscript = {
                speakerId: event.speakerId,
                audioSource: event.audioSource === "system_audio" ? "system_audio" : "microphone",
                utteranceId: event.utteranceId,
                revision: event.revision,
                sourceText: event.sourceText,
                isFinal: event.isFinal,
                createdAt: event.createdAt,
                status: "recognizing"
              };
              setRoomSpeechTranscripts((current) => {
                const existing = current.find((item) => item.utteranceId === transcript.utteranceId);
                if (existing && existing.revision >= transcript.revision) return current;
                return [...current.filter((item) => item.utteranceId !== transcript.utteranceId), transcript].slice(-7);
              });
            }
            if (
              event.type === "speech-translation" &&
              typeof event.speakerId === "string" &&
              typeof event.utteranceId === "string" &&
              typeof event.sourceText === "string" &&
              typeof event.createdAt === "string"
            ) {
              const speakerId = event.speakerId;
              const utteranceId = event.utteranceId;
              const sourceText = event.sourceText;
              const createdAt = event.createdAt;
              const audioSource = event.audioSource === "system_audio" ? "system_audio" : "microphone";
              setRoomSpeechTranscripts((current) => {
                const existing = current.find((item) => item.utteranceId === utteranceId);
                const transcript: RoomSpeechTranscript = {
                  speakerId,
                  audioSource,
                  utteranceId,
                  revision: existing?.revision ?? 0,
                  sourceText,
                  isFinal: true,
                  createdAt,
                  status: "translating"
                };
                return [...current.filter((item) => item.utteranceId !== transcript.utteranceId), transcript].slice(-7);
              });
            }
          } catch {
            setMessage("Không thể đọc sự kiện realtime của phòng.");
          }
        };
        socket.onerror = () => {
          if (!active) return;
          window.clearTimeout(readyTimeout);
          setRoomChatStatus("disconnected");
          setMessage("Không thể kết nối chat realtime của phòng.");
          socket?.close();
          scheduleReconnect();
        };
        socket.onclose = () => {
          if (!active) return;
          if (heartbeatTimer !== undefined) window.clearInterval(heartbeatTimer);
          window.clearTimeout(readyTimeout);
          setRoomChatStatus("disconnected");
          if (ready) setMessage("Kết nối chat đã đóng. Bấm Thử lại để kết nối lại.");
          scheduleReconnect();
        };
      })
      .catch((error: unknown) => {
        if (!active) return;
        window.clearTimeout(readyTimeout);
        setRoomChatStatus("disconnected");
        setMessage(error instanceof Error ? error.message : "Không thể tạo kết nối chat realtime.");
        scheduleReconnect();
      });
    return () => {
      active = false;
      window.clearTimeout(readyTimeout);
      if (heartbeatTimer !== undefined) window.clearInterval(heartbeatTimer);
      if (chatReconnectTimerRef.current !== undefined) window.clearTimeout(chatReconnectTimerRef.current);
      socket?.close();
    };
  }, [page, room?.id, user?.id, chatReconnectAttempt]);

  useEffect(() => {
    const feed = roomChatFeedRef.current;
    if (!feed) return;
    if (chatPrependPositionRef.current) {
      const position = chatPrependPositionRef.current;
      feed.scrollTop = position.scrollTop + feed.scrollHeight - position.scrollHeight;
      chatPrependPositionRef.current = null;
      return;
    }
    if (!chatUserScrolledUpRef.current) {
      feed.scrollTo({ top: feed.scrollHeight, behavior: "smooth" });
    }
  }, [roomChat, roomSpeechTranscripts]);

  useEffect(() => {
    const textarea = chatComposerRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
  }, [chatDraft]);

  useEffect(() => {
    if (!roomSettingsOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setRoomSettingsOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [roomSettingsOpen]);

  useEffect(() => {
    if (page !== "settings") return;
    void loadSessions();
  }, [page]);

  async function loadSessions() {
    setSessionsLoading(true);
    try {
      const result = await request<{ sessions: UserSession[] }>("/auth/sessions");
      setSessions(result.sessions);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể tải phiên đăng nhập.");
    } finally {
      setSessionsLoading(false);
    }
  }

  useEffect(() => {
    if (page !== "history") return;
    void loadHistory();
  }, [page]);

  async function loadHistory() {
    setHistoryLoading(true);
    try {
      const result = await request<{ translations: TranslationRecord[] }>("/translations");
      setHistory(result.translations);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể tải lịch sử dịch.");
    } finally {
      setHistoryLoading(false);
    }
  }

  useEffect(() => {
    if (!room || !isRoomHost) return;
    let active = true;
    const refreshLobby = () => {
      void request<{ members: Array<{ userId: string; joinedAt: string }> }>(`/rooms/${room.id}/pending`)
        .then((result) => { if (active) setPendingMembers(result.members); })
        .catch(() => { if (active) setMessage("Không thể tải danh sách đang chờ."); });
    };
    refreshLobby();
    const timer = window.setInterval(refreshLobby, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [room?.id, isRoomHost]);

  async function authenticate(mode: "login" | "register", email: string, password: string) {
    setBusy(true);
    setMessage("");
    try {
      const result = await request<{ user?: User; csrfToken?: string }>(`/auth/${mode}`, {
        method: "POST",
        body: JSON.stringify({ email, password })
      });
      if (mode === "register") {
        setUser(null);
        setCsrf("");
        setMessage("Nếu có thể tạo tài khoản, hướng dẫn xác minh đã được gửi tới email.");
        return;
      }
      if (!result.user || !result.csrfToken) throw new Error("Đăng nhập trả về dữ liệu không hợp lệ.");
      setUser(result.user);
      setCsrf(result.csrfToken);
      setMessage("Đăng nhập thành công.");
      const activeRoomId = window.sessionStorage.getItem(ACTIVE_ROOM_SESSION_KEY);
      if (activeRoomId && ROOM_ID_PATTERN.test(activeRoomId)) {
        await enterRoom(activeRoomId);
      } else if (activeRoomId) {
        window.sessionStorage.removeItem(ACTIVE_ROOM_SESSION_KEY);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể đăng nhập.");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    try {
      await request("/auth/logout", { method: "POST" });
    } finally {
      setUser(null);
      setCsrf("");
      setRoom(null);
      setRoomToken("");
      window.sessionStorage.removeItem(ACTIVE_ROOM_SESSION_KEY);
    }
  }

  async function revokeSession(sessionId: string) {
    const currentSession = sessions.find((session) => session.id === sessionId)?.isCurrent;
    try {
      await request(`/auth/sessions/${sessionId}`, { method: "DELETE" });
      setSessions((activeSessions) => activeSessions.filter((session) => session.id !== sessionId));
      setMessage("Đã thu hồi phiên đăng nhập.");
      if (currentSession) {
        setUser(null);
        setCsrf("");
        setRoom(null);
        setRoomToken("");
        window.sessionStorage.removeItem(ACTIVE_ROOM_SESSION_KEY);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể thu hồi phiên đăng nhập.");
    }
  }

  async function translate() {
    setBusy(true);
    setTranslated("");
    setMessage("");
    try {
      const result = await request<{ translatedText: string }>("/translations", {
        method: "POST",
        body: JSON.stringify({ text: input, sourceLanguage, targetLanguage, saveHistory })
      });
      setTranslated(result.translatedText);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Dịch thất bại.");
    } finally {
      setBusy(false);
    }
  }

  async function createRoom() {
    if (roomCreationInFlightRef.current) return;
    roomCreationInFlightRef.current = true;
    setRoomCreating(true);
    setMessage("");
    try {
      const created = await request<RoomInfo>("/rooms", {
        method: "POST",
        body: JSON.stringify({
          name: roomName,
          password: roomCreatePassword || undefined,
          lobbyEnabled: true,
          sourceLanguage: roomCreateSourceLanguage,
          targetLanguage: roomCreateTargetLanguage
        })
      });
      setRoomCode(created.code);
      setMessage(`Đã tạo phòng. Mã tham gia: ${created.code}`);
      setRoom(created);
      await enterRoom(created.id);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể tạo phòng.");
    } finally {
      roomCreationInFlightRef.current = false;
      setRoomCreating(false);
    }
  }

  async function joinRoom() {
    if (roomJoining) return;
    setRoomJoining(true);
    setMessage("");
    try {
      const joined = await request<{ roomId: string; status: string; message: string }>("/rooms/join", {
        method: "POST",
        body: JSON.stringify({
          code: roomCode.trim() || undefined,
          inviteToken: roomInviteToken.trim() || undefined,
          password: roomPassword || undefined
        })
      });
      if (joined.status === "pending") {
        setMessage("Đang chờ host duyệt yêu cầu tham gia.");
        setWaitingRoomId(joined.roomId);
        return;
      }
      setRoomInviteToken("");
      await enterRoom(joined.roomId);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể tham gia phòng.");
    } finally {
      setRoomJoining(false);
    }
  }

  async function enterRoom(roomId: string) {
    try {
      const roomDetails = await request<{
        id: string;
        code: string;
        name: string;
        roomSourceLanguage: string;
        roomTargetLanguage: string;
        role: string;
        locked: boolean;
        realtimeEnabled: boolean;
        sourceLanguage: string | null;
        targetLanguage: string;
        languagePreferencesSet: boolean;
        preferredLanguage: string | null;
        realtimeAvailable: boolean;
        members: Array<{ userId: string; role: string }>;
      }>(`/rooms/${roomId}`);
      if (!roomDetails.preferredLanguage && !roomDetails.languagePreferencesSet) {
        const browserLanguage = navigator.language.toLowerCase();
        const detectedLanguage = sourceLanguages.find((language) =>
          language.code.toLowerCase() === browserLanguage ||
          language.code.toLowerCase() === browserLanguage.split("-")[0]
        );
        setPendingLanguageRoomId(roomId);
        setLanguagePreferenceDraft(detectedLanguage?.code || "vi");
        setLanguagePreferenceDialogOpen(true);
        return;
      }
      const history = await request<{ messages: RoomChatMessage[]; hasMore: boolean }>(`/rooms/${roomDetails.id}/chat`);
      await request(`/rooms/${roomDetails.id}/preferences`, {
        method: "PATCH",
        body: JSON.stringify({ sttConsent: false, systemAudioConsent: false })
      });
      setRoom({
        id: roomDetails.id,
        code: roomDetails.code,
        name: roomDetails.name,
        roomSourceLanguage: roomDetails.roomSourceLanguage,
        roomTargetLanguage: roomDetails.roomTargetLanguage,
        realtimeEnabled: roomDetails.realtimeEnabled
      });
      setRoomNameDraft(roomDetails.name);
      window.sessionStorage.setItem(ACTIVE_ROOM_SESSION_KEY, roomDetails.id);
      setIsRoomHost(roomDetails.role === "host");
      setRoomLocked(roomDetails.locked);
      setRoomMembers(roomDetails.members);
      setInviteLink("");
      setRoomSettingsOpen(false);
      setSttConsent(false);
      setSystemAudioConsent(false);
      setMeetingSourceLanguage(roomDetails.sourceLanguage || "auto");
      setMeetingTargetLanguage(roomDetails.targetLanguage);
      setRealtimeAvailable(roomDetails.realtimeAvailable);
      setRoomSpeechTranscripts([]);
      setRoomChat(history.messages);
      setRoomChatHasMore(history.hasMore);
      setRoomChatLoadingOlder(false);
      chatPrependPositionRef.current = null;
      setRoomChatStatus("connecting");
      setChatDraft("");
      setMicrophoneEnabled(false);
      setCallConnected(false);
      setCameraEnabled(false);
      setRoomToken("");
      setRoomUrl(LIVEKIT_FALLBACK);
      setPage("meeting");
    } catch (error) {
      window.sessionStorage.removeItem(ACTIVE_ROOM_SESSION_KEY);
      setMessage(error instanceof Error ? error.message : "Không thể kết nối phòng.");
    }
  }

  async function openRoomHistory(historyRoom: MeetingHistoryRoom, before?: string) {
    setRoomHistoryLoading(true);
    try {
      const history = await request<{ messages: RoomChatMessage[]; hasMore: boolean }>(
        `/rooms/${historyRoom.id}/chat${before ? `?before=${encodeURIComponent(before)}` : ""}`
      );
      setRoomHistoryRoom(historyRoom);
      setRoomHistoryMessages((current) => before ? [...history.messages, ...current] : history.messages);
      setRoomHistoryHasMore(history.hasMore);
      setPage("room-history");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể tải nội dung phòng họp.");
    } finally {
      setRoomHistoryLoading(false);
    }
  }

  async function openMeetingHistoryRoom(historyRoom: MeetingHistoryRoom) {
    const available = !historyRoom.closedAt && new Date(historyRoom.expiresAt).getTime() > Date.now();
    if (available && !historyRoom.locked && historyRoom.status === "left") {
      try {
        const result = await request<{ roomId: string; status: string }>("/rooms/" + historyRoom.id + "/rejoin", {
          method: "POST"
        });
        if (result.status === "pending") {
          setWaitingRoomId(result.roomId);
          setMessage("Đang chờ host duyệt yêu cầu vào lại phòng.");
          await loadMeetingHistoryRooms();
          return;
        }
        await enterRoom(result.roomId);
        return;
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Không thể vào lại phòng.");
        return;
      }
    }
    if (available && !historyRoom.locked && historyRoom.status === "approved") {
      await enterRoom(historyRoom.id);
      return;
    }
    await openRoomHistory(historyRoom);
  }

  async function renameRoom() {
    if (!room || !isRoomHost || roomNameSaving) return;
    const name = roomNameDraft.trim();
    if (!name || name.length > 100) {
      setMessage("Tên phòng phải có từ 1 đến 100 ký tự.");
      return;
    }
    setRoomNameSaving(true);
    try {
      await request<{ id: string; name: string }>(`/rooms/${room.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name })
      });
      setRoom((current) => current ? { ...current, name } : current);
      setMeetingHistoryRooms((rooms) => rooms.map((item) => item.id === room.id ? { ...item, name } : item));
      setMessage("Đã đổi tên phòng họp.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể đổi tên phòng họp.");
    } finally {
      setRoomNameSaving(false);
    }
  }

  async function loadOlderRoomHistory() {
    if (!roomHistoryRoom || !roomHistoryHasMore || roomHistoryLoading || !roomHistoryMessages[0]) return;
    await openRoomHistory(roomHistoryRoom, roomHistoryMessages[0].messageId);
  }

  async function loadOlderRoomChat() {
    if (!room || !roomChatHasMore || roomChatLoadingOlder || !roomChat[0]) return;
    setRoomChatLoadingOlder(true);
    try {
      const history = await request<{
        messages: RoomChatMessage[];
        hasMore: boolean;
      }>(`/rooms/${room.id}/chat?before=${encodeURIComponent(roomChat[0].messageId)}`);
      const feed = roomChatFeedRef.current;
      if (feed) {
        chatPrependPositionRef.current = { scrollHeight: feed.scrollHeight, scrollTop: feed.scrollTop };
      }
      setRoomChat((current) => [...history.messages, ...current]);
      setRoomChatHasMore(history.hasMore);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể tải lịch sử chat cũ hơn.");
    } finally {
      setRoomChatLoadingOlder(false);
    }
  }

  async function sendRoomChat(text = chatDraft, clearDraft = true) {
    const sourceText = text.trim();
    if (!room || !user || roomChatStatus !== "connected" || !sourceText || chatSendingRef.current) return;
    const optimisticMessageId = `pending-${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    setRoomChat((current) => [...current.slice(-99), {
      messageId: optimisticMessageId,
      senderId: user.id,
      sourceText,
      sourceLanguage: meetingSourceLanguage === "auto" ? undefined : meetingSourceLanguage,
      targetLanguage: meetingTargetLanguage,
      translationStatus: "pending",
      createdAt
    }]);
    chatSendingRef.current = true;
    setChatSending(true);
    try {
      const result = await request<{
        messageId: string;
        sourceLanguage?: string;
        targetLanguage: string;
        translatedText: string;
        createdAt: string;
      }>(`/rooms/${room.id}/chat`, {
        method: "POST",
        body: JSON.stringify({
          text: sourceText,
          sourceLanguage: meetingSourceLanguage === "auto" ? undefined : meetingSourceLanguage
        })
      });
      setRoomChat((current) => current.map((item) => item.messageId === optimisticMessageId
        ? {
            ...item,
            messageId: result.messageId,
            sourceLanguage: result.sourceLanguage || item.sourceLanguage,
            targetLanguage: result.targetLanguage,
            translatedText: result.translatedText,
            translationStatus: "complete",
            createdAt: result.createdAt
          }
        : item));
      if (clearDraft) setChatDraft("");
      setMessage("");
    } catch (error) {
      setRoomChat((current) => current.map((item) => item.messageId === optimisticMessageId
        ? { ...item, translationStatus: "failed" }
        : item));
      setMessage(error instanceof Error ? error.message : "Không thể gửi hoặc dịch tin nhắn.");
    } finally {
      chatSendingRef.current = false;
      setChatSending(false);
    }
  }

  async function copyText(text: string, successMessage: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(successMessage);
    } catch (error) {
      setMessage(error instanceof Error ? `Không thể sao chép: ${error.message}` : "Không thể sao chép nội dung.");
    }
  }

  function speakRoomMessage(item: RoomChatMessage) {
    const text = item.senderId === user?.id ? item.sourceText : item.translatedText || item.sourceText;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = meetingSourceLanguage === "auto" ? navigator.language : meetingSourceLanguage;
    window.speechSynthesis.speak(utterance);
  }

  async function enableRoomMedia() {
    if (!room || mediaConnecting) return;
    setMediaConnecting(true);
    try {
      if (!microphoneEnabled && !cameraEnabled) {
        const tokenResult = await request<{ token: string; url: string }>(`/rooms/${room.id}/livekit-token`, {
          method: "POST"
        });
        setRoomToken(tokenResult.token);
        setRoomUrl(tokenResult.url);
      }
      setCameraEnabled(true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể kết nối âm thanh/video.");
    } finally {
      setMediaConnecting(false);
    }
  }

  function beginMeetingPanelResize(event: React.PointerEvent<HTMLDivElement>) {
    const container = event.currentTarget.parentElement;
    if (!container) return;
    event.preventDefault();
    meetingResizeRef.current = {
      pointerId: event.pointerId,
      axis: isNarrowMeetingLayout ? "y" : "x",
      bounds: container.getBoundingClientRect()
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsResizingMeetingPanels(true);
  }

  function moveMeetingPanelResize(event: React.PointerEvent<HTMLDivElement>) {
    const resize = meetingResizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    if (resize.axis === "x") {
      const chatWidth = ((resize.bounds.right - event.clientX) / resize.bounds.width) * 100;
      setMeetingChatWidth(Math.max(25, Math.min(55, chatWidth)));
    } else {
      const videoHeight = ((event.clientY - resize.bounds.top) / resize.bounds.height) * 100;
      setMeetingVideoHeight(Math.max(30, Math.min(70, videoHeight)));
    }
  }

  function endMeetingPanelResize(event: React.PointerEvent<HTMLDivElement>) {
    if (meetingResizeRef.current?.pointerId !== event.pointerId) return;
    meetingResizeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setIsResizingMeetingPanels(false);
  }

  function adjustMeetingPanelSize(event: React.KeyboardEvent<HTMLDivElement>) {
    const { key } = event;
    if (isNarrowMeetingLayout && (key === "ArrowUp" || key === "ArrowDown")) {
      event.preventDefault();
      setMeetingVideoHeight((height) => Math.max(30, Math.min(70, height + (key === "ArrowDown" ? 2 : -2))));
    } else if (!isNarrowMeetingLayout && (key === "ArrowLeft" || key === "ArrowRight")) {
      event.preventDefault();
      setMeetingChatWidth((width) => Math.max(25, Math.min(55, width + (key === "ArrowLeft" ? 2 : -2))));
    }
  }

  function openLanguagePreferenceDialog() {
    const browserLanguage = navigator.language.toLowerCase();
    const detectedLanguage = sourceLanguages.find((language) =>
      language.code.toLowerCase() === browserLanguage ||
      language.code.toLowerCase() === browserLanguage.split("-")[0]
    );
    setLanguagePreferenceDraft(user?.preferredLanguage || detectedLanguage?.code || "vi");
    setLanguagePreferenceDialogOpen(true);
  }

  async function saveLanguagePreference() {
    if (languagePreferenceSaving || !languagePreferenceDraft) return;
    setLanguagePreferenceSaving(true);
    try {
      const result = await request<{ preferredLanguage: string }>("/auth/preferences", {
        method: "PATCH",
        body: JSON.stringify({ preferredLanguage: languagePreferenceDraft })
      });
      setUser((current) => current ? { ...current, preferredLanguage: result.preferredLanguage } : current);
      setLanguagePreferenceDialogOpen(false);
      setMessage("Đã lưu ngôn ngữ mặc định của bạn.");
      const pendingRoomId = pendingLanguageRoomId;
      setPendingLanguageRoomId(null);
      if (pendingRoomId) await enterRoom(pendingRoomId);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể lưu ngôn ngữ mặc định.");
    } finally {
      setLanguagePreferenceSaving(false);
    }
  }

  async function updateRoomPreferences(changes: {
    sttConsent?: boolean;
    systemAudioConsent?: boolean;
    sourceLanguage?: string;
    targetLanguage?: string;
  }): Promise<boolean> {
    const updatesLanguage = changes.sourceLanguage !== undefined || changes.targetLanguage !== undefined;
    if (!room || (updatesLanguage && languageSaving)) return false;
    if (updatesLanguage) setLanguageSaving(true);
    try {
      const updated = await request<{
        sttConsent: boolean;
        systemAudioConsent: boolean;
        sourceLanguage: string | null;
        targetLanguage: string;
        realtimeEnabled: boolean;
      }>(`/rooms/${room.id}/preferences`, {
        method: "PATCH",
        body: JSON.stringify(changes)
      });
      setSttConsent(updated.sttConsent);
      setSystemAudioConsent(updated.systemAudioConsent);
      setMeetingSourceLanguage(updated.sourceLanguage || "auto");
      setMeetingTargetLanguage(updated.targetLanguage);
      setRoom((current) => current ? { ...current, realtimeEnabled: updated.realtimeEnabled } : current);
      if (!updated.sttConsent && user) {
        setRoomSpeechTranscripts((current) =>
          current.filter((item) => item.speakerId !== user.id || item.audioSource !== "microphone")
        );
      }
      if (!updated.systemAudioConsent && user) {
        setRoomSpeechTranscripts((current) =>
          current.filter((item) => item.speakerId !== user.id || item.audioSource !== "system_audio")
        );
      }
      if (updatesLanguage && updated.realtimeEnabled) {
        const capture = systemAudioCaptureRef.current;
        try {
          if (updated.sttConsent && callConnected && microphoneEnabled) {
            await capture?.stopSpeech("microphone", false);
            await capture?.startSpeech("microphone");
          }
          if (updated.systemAudioConsent) {
            await capture?.stopSpeech("system_audio", false);
            await capture?.startSpeech("system_audio");
          }
        } catch (error) {
          setMessage(error instanceof Error ? error.message : "Không thể khởi động lại nhận dạng giọng nói.");
          return true;
        }
      }
      setMessage(updatesLanguage
        ? "Đã lưu ngôn ngữ của bạn cho phòng."
        : "Đã cập nhật tùy chọn quyền riêng tư.");
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể cập nhật tùy chọn phòng.");
      return false;
    } finally {
      if (updatesLanguage) setLanguageSaving(false);
    }
  }

  async function swapMeetingLanguages() {
    if (meetingSourceLanguage === "auto") {
      setMessage("Hãy chọn ngôn ngữ nói trước khi đổi chiều dịch.");
      return;
    }
    await updateRoomPreferences({
      sourceLanguage: meetingTargetLanguage,
      targetLanguage: meetingSourceLanguage
    });
  }

  async function selectMeetingLanguage(language: string, isSource: boolean) {
    const otherLanguage = meetingLanguagePair.find((code) => code !== language);
    if (!otherLanguage) return;
    await updateRoomPreferences(isSource
      ? { sourceLanguage: language, targetLanguage: otherLanguage }
      : { sourceLanguage: otherLanguage, targetLanguage: language });
  }

  async function toggleSpeechRecognition() {
    if (!room || !callConnected || !microphoneEnabled || speechToggleSaving) return;
    setSpeechToggleSaving(true);
    const capture = systemAudioCaptureRef.current;
    try {
      const enabled = !sttConsent;
      if (enabled) {
        if (!capture) throw new Error("Audio capture is not ready.");
        await capture.prepareSpeech("microphone");
        const saved = await updateRoomPreferences({ sttConsent: true });
        if (!saved) {
          await capture.stopSpeech("microphone");
          return;
        }
        try {
          await capture.startSpeech("microphone");
        } catch (error) {
          await updateRoomPreferences({ sttConsent: false });
          await capture.stopSpeech("microphone");
          throw error;
        }
      } else {
        await capture?.stopSpeech("microphone");
        const saved = await updateRoomPreferences({ sttConsent: false });
        if (!saved) return;
      }
      setMessage(enabled
        ? "Đã bật nhận dạng giọng nói từ mic của bạn và tự động bật xử lý realtime cho phòng."
        : "Đã rút đồng ý nhận dạng giọng nói.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể cập nhật nhận dạng giọng nói.");
    } finally {
      setSpeechToggleSaving(false);
    }
  }

  function handleMicrophoneChange(enabled: boolean) {
    setMicrophoneEnabled(enabled);
    if (enabled || !room || !sttConsent) return;
    setSttConsent(false);
    void systemAudioCaptureRef.current?.stopSpeech("microphone").catch((error: unknown) =>
      setMessage(error instanceof Error ? error.message : "Không thể dừng nhận dạng mic."));
    setRoomSpeechTranscripts((current) =>
      current.filter((item) => item.speakerId !== user?.id || item.audioSource !== "microphone")
    );
    void updateRoomPreferences({ sttConsent: false });
  }

  async function handleSystemAudioEnded() {
    await systemAudioCaptureRef.current?.stopSpeech("system_audio");
    const updated = await updateRoomPreferences({ systemAudioConsent: false });
    setSystemAudioConsent(false);
    if (updated) setMessage("Chia sẻ âm thanh hệ thống đã kết thúc.");
  }

  async function handleCallDisconnected() {
    await systemAudioCaptureRef.current?.stopSpeech("microphone");
    await systemAudioCaptureRef.current?.stop();
    setCallConnected(false);
    setMicrophoneEnabled(false);
    setCameraEnabled(false);
    setRoomToken("");
    setRoomUrl(LIVEKIT_FALLBACK);
    setSttConsent(false);
    setSystemAudioConsent(false);
    setRoomSpeechTranscripts((current) =>
      current.filter((item) => item.speakerId !== user?.id)
    );
    if (room) await updateRoomPreferences({ sttConsent: false, systemAudioConsent: false });
  }

  async function toggleSystemAudioCapture() {
    if (!room || !callConnected || systemAudioSaving) return;
    const capture = systemAudioCaptureRef.current;
    if (!capture) {
      setMessage("Cuộc gọi chưa sẵn sàng để chia sẻ âm thanh hệ thống.");
      return;
    }
    setSystemAudioSaving(true);
    try {
      if (systemAudioConsent) {
        await capture.stopSpeech("system_audio");
        const revoked = await updateRoomPreferences({ systemAudioConsent: false });
        await capture.stop();
        setSystemAudioConsent(false);
        if (!revoked) return;
        setMessage("Đã tắt nhận diện âm thanh hệ thống.");
        return;
      }

      await capture.start();
      await capture.prepareSpeech("system_audio");
      const consentGranted = await updateRoomPreferences({ systemAudioConsent: true });
      if (!consentGranted) {
        await capture.stopSpeech("system_audio");
        await capture.stop();
        return;
      }
      try {
        await capture.startSpeech("system_audio");
      } catch (error) {
        await updateRoomPreferences({ systemAudioConsent: false });
        await capture.stopSpeech("system_audio");
        await capture.stop();
        throw error;
      }
      setMessage("Đã bật nhận diện âm thanh hệ thống và tự động bật xử lý realtime cho phòng.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể bật nhận diện âm thanh hệ thống.");
    } finally {
      setSystemAudioSaving(false);
    }
  }

  async function toggleRoomRealtime() {
    if (!room || !isRoomHost || speechToggleSaving) return;
    const enabled = !room.realtimeEnabled;
    if (enabled && !realtimeAvailable) {
      setMessage("Chưa cấu hình Gemini API key cho nhận dạng thời gian thực.");
      return;
    }
    setSpeechToggleSaving(true);
    try {
      const result = await request<{ enabled: boolean }>(`/rooms/${room.id}/realtime`, {
        method: "PATCH",
        body: JSON.stringify({ enabled })
      });
      setRoom((current) => current?.id === room.id
        ? { ...current, realtimeEnabled: result.enabled }
        : current);
      if (!enabled) setRoomSpeechTranscripts([]);
      setMessage(enabled
        ? "Đã bật nhận dạng cho cả phòng; chỉ thành viên đã đồng ý mới được xử lý."
        : "Đã tắt nhận dạng cho cả phòng.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể cập nhật nhận dạng cho phòng.");
    } finally {
      setSpeechToggleSaving(false);
    }
  }

  async function deleteTranslation(id: string) {
    try {
      await request(`/translations/${id}`, { method: "DELETE" });
      setHistory((records) => records.filter((record) => record.id !== id));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể xóa bản dịch.");
    }
  }

  async function deleteRoom(id: string) {
    setRoomDeleteTargetId(null);
    setDeletingRoomId(id);
    try {
      await request(`/rooms/${id}`, { method: "DELETE" });
      setMeetingHistoryRooms((current) => current.filter((item) => item.id !== id));
      if (roomHistoryRoom?.id === id) {
        setRoomHistoryRoom(null);
        setRoomHistoryMessages([]);
        setPage("rooms");
      }
      if (room?.id === id) await leaveRoom(true);
      setMessage("Đã xóa phòng và toàn bộ nội dung liên quan.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể xóa phòng.");
    } finally {
      setDeletingRoomId(null);
    }
  }

  async function deleteAccount() {
    if (!accountPassword || !window.confirm("Xóa tài khoản và dữ liệu liên quan? Thao tác này không thể hoàn tác.")) return;
    try {
      await request("/auth/account", { method: "DELETE", body: JSON.stringify({ password: accountPassword }) });
      setUser(null);
      setCsrf("");
      setRoom(null);
      setRoomToken("");
      setAccountPassword("");
      window.sessionStorage.removeItem(ACTIVE_ROOM_SESSION_KEY);
      setMessage("Tài khoản và dữ liệu liên quan đã được xóa.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể xóa tài khoản.");
    }
  }

  async function leaveRoom(skipServerUpdate = false) {
    setRoomSettingsOpen(false);
    let leaveError: string | null = null;
    try {
      await systemAudioCaptureRef.current?.stop();
    } catch (error) {
      leaveError = error instanceof Error ? error.message : "Không thể dừng chia sẻ âm thanh hệ thống.";
    }
    if (room && !skipServerUpdate) {
      try {
        const result = await request<{ deleted?: boolean }>(
          `/rooms/${room.id}/${isRoomHost ? "close" : "leave"}`,
          { method: "POST" }
        );
        if (result.deleted) {
          setMeetingHistoryRooms((current) => current.filter((item) => item.id !== room.id));
        }
      } catch (error) {
        leaveError = error instanceof Error ? error.message : leaveError || "Không thể cập nhật trạng thái rời phòng.";
      }
    }
    setRoom(null);
    window.sessionStorage.removeItem(ACTIVE_ROOM_SESSION_KEY);
    setRoomToken("");
    setRoomChat([]);
    setRoomChatHasMore(false);
    setRoomChatLoadingOlder(false);
    chatPrependPositionRef.current = null;
    setRoomSpeechTranscripts([]);
    setChatDraft("");
    setMicrophoneEnabled(false);
    setCallConnected(false);
    setSttConsent(false);
    setSystemAudioConsent(false);
    setCameraEnabled(false);
    setWaitingRoomId("");
    setPendingMembers([]);
    setDismissedLobbyMemberIds([]);
    setRoomMembers([]);
    setInviteLink("");
    setPage("rooms");
    if (leaveError) setMessage(leaveError);
  }

  async function decideLobbyMember(userId: string, action: "approve" | "reject") {
    if (!room || lobbyDecisionUserId) return;
    setLobbyDecisionUserId(userId);
    try {
      await request(`/rooms/${room.id}/approve`, {
        method: "POST",
        body: JSON.stringify({ userId, action })
      });
      setPendingMembers((members) => members.filter((member) => member.userId !== userId));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể cập nhật yêu cầu.");
    } finally {
      setLobbyDecisionUserId(null);
    }
  }

  async function toggleRoomLock() {
    if (!room) return;
    try {
      const result = await request<{ locked: boolean }>(`/rooms/${room.id}/lock`, {
        method: "POST",
        body: JSON.stringify({ locked: !roomLocked })
      });
      setRoomLocked(result.locked);
      if (result.locked) {
        setRoomMembers((members) => members.filter((member) => member.role === "host"));
        setPendingMembers([]);
        setMessage("Đã khóa phòng và ngắt kết nối người tham gia. Họ có thể xin vào lại sau khi mở khóa.");
      } else {
        setMessage("Đã mở khóa phòng.");
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể thay đổi trạng thái phòng.");
    }
  }

  async function rotateInvite() {
    if (!room) return;
    if (inviteLink) {
      await copyText(inviteLink, "Đã sao chép link mời.");
      return;
    }
    try {
      const result = await request<{ token: string }>(`/rooms/${room.id}/rotate-invite`, { method: "POST" });
      const link = `${window.location.origin}/#invite=${encodeURIComponent(result.token)}`;
      setInviteLink(link);
      await navigator.clipboard.writeText(link);
      setRoomInviteToken(result.token);
      setMessage("Đã tạo link mời mới và sao chép vào clipboard. Link mời cũ đã bị thu hồi.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể tạo link mời.");
    }
  }

  async function kickMember(userId: string) {
    if (!room) return;
    try {
      await request(`/rooms/${room.id}/kick`, {
        method: "POST",
        body: JSON.stringify({ userId })
      });
      setRoomMembers((members) => members.filter((member) => member.userId !== userId));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể loại thành viên.");
    }
  }

  if (window.location.pathname === "/verify-email") {
    return <ActionScreen type="verify" />;
  }
  if (window.location.pathname === "/reset-password") {
    return <ActionScreen type="reset" />;
  }
  if (!user) return <AuthScreen onAuth={authenticate} onForgot={async (email) => {
    try {
      await request("/auth/forgot-password", { method: "POST", body: JSON.stringify({ email }) });
      setMessage("Nếu tài khoản tồn tại, hướng dẫn khôi phục đã được gửi tới email.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không thể gửi yêu cầu.");
    }
  }} busy={busy} message={message} />;

  const meetingLanguagePair = room
    ? [room.roomSourceLanguage, room.roomTargetLanguage].filter((language): language is string => Boolean(language))
    : [];
  const creationLanguages = targetLanguages.filter((language) => language.code !== roomCreateTargetLanguage);
  const filteredMeetingHistoryRooms = meetingHistoryRooms
    .filter((historyRoom) => {
      const available = !historyRoom.closedAt && new Date(historyRoom.expiresAt).getTime() > Date.now();
      const matchesFilter = meetingHistoryFilter === "all"
        || (meetingHistoryFilter === "active" && available)
        || (meetingHistoryFilter === "ended" && !available);
      const query = meetingHistorySearch.trim().toLowerCase();
      return matchesFilter && (
        !query
        || historyRoom.name.toLowerCase().includes(query)
        || historyRoom.code.toLowerCase().includes(query)
      );
    })
    .sort((a, b) => {
      const aTime = new Date(a.createdAt).getTime();
      const bTime = new Date(b.createdAt).getTime();
      return meetingHistorySort === "newest" ? bTime - aTime : aTime - bTime;
    });

  return (
    <div className={page === "meeting" ? "app-shell meeting-shell" : "app-shell"}>
      <aside className="sidebar">
        <div className="brand"><span className="brand-icon">T</span><span>Trans Meet</span></div>
        <div className="nav-label">WORKSPACE</div>
        <button className={page === "translate" ? "nav-item active" : "nav-item"} onClick={() => setPage("translate")}><MessageSquareText size={18} /><span>Dịch tin nhắn</span></button>
        <button className={page === "history" ? "nav-item active" : "nav-item"} onClick={() => setPage("history")}><Eye size={18} /><span>Lịch sử</span></button>
        <button className={page === "meeting" || page === "rooms" || page === "room-history" ? "nav-item active" : "nav-item"} onClick={() => setPage("rooms")}><Video size={18} /><span>Phòng họp</span></button>
        <div className="sidebar-spacer" />
        <button className="nav-item" onClick={openLanguagePreferenceDialog}><Languages size={18} /><span>Ngôn ngữ mặc định</span></button>
        <button className={page === "settings" ? "nav-item active" : "nav-item"} onClick={() => setPage("settings")}><Settings size={18} /><span>Tài khoản &amp; bảo mật</span></button>
        <div className="profile"><div className="avatar">{user.email.slice(0, 1).toUpperCase()}</div><div className="profile-meta"><strong>{user.email}</strong><small>{user.emailVerified ? "Tài khoản đã xác minh" : "Chưa xác minh email"}</small></div><button className="icon-button" title="Đăng xuất" aria-label="Đăng xuất" onClick={() => void logout()}><LogOut size={17} /></button></div>
      </aside>
      {languagePreferenceDialogOpen && <div
        className="language-preference-backdrop"
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !pendingLanguageRoomId) setLanguagePreferenceDialogOpen(false);
        }}
      >
        <section className="language-preference-dialog" role="dialog" aria-modal="true" aria-labelledby="language-preference-title">
          <div className="language-preference-heading">
            <div><span className="section-kicker">TÙY CHỌN CUỘC HỌP</span><h2 id="language-preference-title">Ngôn ngữ của tôi</h2></div>
            {!pendingLanguageRoomId && <button type="button" className="toolbar-icon-button" aria-label="Đóng" onClick={() => setLanguagePreferenceDialogOpen(false)}>×</button>}
          </div>
          <p>{pendingLanguageRoomId
            ? "Chọn ngôn ngữ bạn thường dùng. Lựa chọn này sẽ được lưu vào tài khoản và dùng làm mặc định cho các phòng mới."
            : "Ngôn ngữ này được lưu vào tài khoản và dùng làm mặc định cho các phòng mới. Lựa chọn riêng của từng phòng vẫn được giữ nguyên."}</p>
          <label className="field">Ngôn ngữ tôi sử dụng
            <select
              value={languagePreferenceDraft}
              onChange={(event) => setLanguagePreferenceDraft(event.target.value)}
              disabled={sourceLanguages.length === 0 || languagePreferenceSaving}
            >
              {sourceLanguages.filter((language) => language.code !== "auto").map((language) =>
                <option key={language.code} value={language.code}>{language.name}</option>
              )}
            </select>
          </label>
          <div className="language-preference-direction">
            {languagePreferenceDraft === "vi" ? "Mặc định bản dịch: Tiếng Việt → Tiếng Nhật" : `Mặc định bản dịch: ${sourceLanguages.find((language) => language.code === languagePreferenceDraft)?.name || languagePreferenceDraft.toUpperCase()} → Tiếng Việt`}
          </div>
          <div className="language-preference-actions">
            {!pendingLanguageRoomId && <button type="button" className="button secondary" onClick={() => setLanguagePreferenceDialogOpen(false)}>Hủy</button>}
            <button type="button" className="button primary" disabled={!languagePreferenceDraft || sourceLanguages.length === 0 || languagePreferenceSaving} onClick={() => void saveLanguagePreference()}>
              {languagePreferenceSaving ? "Đang lưu…" : pendingLanguageRoomId ? "Lưu và vào phòng" : "Lưu ngôn ngữ"}
            </button>
          </div>
        </section>
      </div>}
      {roomDeleteTargetId && <div
        className="room-delete-backdrop"
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) setRoomDeleteTargetId(null);
        }}
      >
        <section className="room-delete-dialog" role="dialog" aria-modal="true" aria-labelledby="room-delete-title">
          <div className="room-delete-icon"><Trash2 size={20} /></div>
          <div><span className="section-kicker">XÓA PHÒNG HỌP</span><h2 id="room-delete-title">Xác nhận xóa phòng?</h2></div>
          <p>Phòng, tin nhắn, thành viên và lời mời liên quan sẽ bị xóa vĩnh viễn. Thao tác này không thể hoàn tác.</p>
          <div className="room-delete-actions">
            <button type="button" className="button secondary" onClick={() => setRoomDeleteTargetId(null)}>Hủy</button>
            <button type="button" className="button danger" disabled={deletingRoomId === roomDeleteTargetId} onClick={() => void deleteRoom(roomDeleteTargetId)}>
              {deletingRoomId === roomDeleteTargetId ? <><LoaderCircle className="spin" size={15} /> Đang xóa…</> : "Xác nhận xóa"}
            </button>
          </div>
        </section>
      </div>}
      <main className={page === "meeting" ? "main meeting-main" : "main"}>
        <header className="topbar">
          <div>
            <span className="eyebrow">TRANS MEET / WORKSPACE</span>
            <h1>{page === "translate" ? "Dịch tin nhắn" : page === "history" ? "Lịch sử dịch" : page === "settings" ? "Tài khoản & bảo mật" : page === "meeting" ? "Phòng họp" : page === "room-history" ? "Nội dung cuộc họp" : "Cuộc họp"}</h1>
            {(page === "rooms" || page === "room-history") && <p className="workspace-subtitle">Quản lý và tạo các cuộc họp trực tuyến của bạn.</p>}
          </div>
          <div className="secure-pill"><span /> Phiên được bảo vệ</div>
        </header>
        {message && <div className="notice" role="status">
          <span>{message}</span>
          <button type="button" aria-label="Đóng thông báo" onClick={() => setMessage("")}>×</button>
        </div>}
        {page === "translate" && <section className="content-card">
          <div className="card-intro"><div><span className="section-kicker">DỊCH VĂN BẢN</span><h2>Viết tự nhiên. Hiểu mọi ngôn ngữ.</h2><p>Nội dung chỉ được gửi tới {translationProvider === "google-cloud-translation" ? "Google Cloud Translation" : translationProvider === "mock" ? "mock provider" : "Gemini"} khi bạn yêu cầu dịch.</p></div><span className="sparkle">✳</span></div>
          <div className="language-row"><label>Ngôn ngữ nguồn<select value={sourceLanguage} onChange={(event) => setSourceLanguage(event.target.value)}>{sourceLanguages.map((language) => <option key={language.code} value={language.code}>{language.name}</option>)}</select></label><span className="swap">→</span><label>Ngôn ngữ đích<select value={targetLanguage} onChange={(event) => setTargetLanguage(event.target.value)}>{targetLanguages.map((language) => <option key={language.code} value={language.code}>{language.name}</option>)}</select></label></div>
          <div className="translation-grid"><label className="text-panel"><span>VĂN BẢN GỐC <small>{input.length}/20.000</small></span><textarea value={input} maxLength={20000} onChange={(event) => setInput(event.target.value)} placeholder="Nhập hoặc dán tin nhắn cần dịch..." /><div className="panel-foot">Không tự đồng bộ với ứng dụng chat bên ngoài.</div></label><label className="text-panel result-panel"><span>BẢN DỊCH</span><div className="result-text">{translated || <span className="muted">Bản dịch sẽ xuất hiện ở đây.</span>}</div><div className="panel-foot">{translated && <button className="text-button" onClick={() => void navigator.clipboard.writeText(translated)}>Sao chép</button>}</div></label></div>
          <div className="form-actions"><label className="check"><input type="checkbox" checked={saveHistory} onChange={(event) => setSaveHistory(event.target.checked)} /> Lưu lịch sử bản dịch</label><button className="button primary" disabled={!input.trim() || busy} onClick={() => void translate()}>{busy ? "Đang dịch…" : "Dịch văn bản"} <span>→</span></button></div>
        </section>}
        {page === "rooms" && <section className="content-card rooms-card">
          <div className="room-actions-grid">
            <section className="room-action-card">
              <div className="room-action-heading"><div className="room-action-icon"><Plus size={18} /></div><div><span className="section-kicker">CUỘC HỌP MỚI</span><h3>Khởi tạo cuộc họp</h3></div></div>
              <label className="field">Tên phòng<input value={roomName} onChange={(event) => setRoomName(event.target.value)} placeholder="Ví dụ: Cuộc họp nhóm" /></label>
              <div className="room-language-fields">
                <label className="field">Ngôn ngữ của người tạo<select value={roomCreateSourceLanguage} onChange={(event) => setRoomCreateSourceLanguage(event.target.value)}>
                {creationLanguages.map((language) => <option key={language.code} value={language.code}>{language.name}</option>)}
                </select></label>
                <label className="field">Ngôn ngữ của thành viên<select value={roomCreateTargetLanguage} onChange={(event) => setRoomCreateTargetLanguage(event.target.value)}>
                {targetLanguages.filter((language) => language.code !== roomCreateSourceLanguage).map((language) => <option key={language.code} value={language.code}>{language.name}</option>)}
                </select></label>
              </div>
              <label className="field">Mật khẩu phòng tùy chọn<div className="input-with-icon"><LockKeyhole size={15} /><input type="password" minLength={10} maxLength={128} value={roomCreatePassword} onChange={(event) => setRoomCreatePassword(event.target.value)} placeholder="Ít nhất 10 ký tự" /></div></label>
              <button className="button primary full room-primary-action" disabled={roomCreating || !roomName.trim() || targetLanguages.length < 2 || roomCreateSourceLanguage === roomCreateTargetLanguage} onClick={() => void createRoom()}>
                {roomCreating ? <><LoaderCircle className="spin" size={16} /> Đang tạo phòng…</> : <>Tạo phòng mới <Plus size={16} /></>}
              </button>
            </section>
            <section className="room-action-card">
              <div className="room-action-heading"><div className="room-action-icon join"><LogIn size={18} /></div><div><span className="section-kicker">THAM GIA</span><h3>Vào cuộc họp có sẵn</h3></div></div>
              <label className="field">Mã phòng<div className="input-with-icon"><Video size={15} /><input value={roomCode} onChange={(event) => setRoomCode(event.target.value)} placeholder="Nhập mã phòng" /></div></label>
              <label className="field">Link mời hoặc mã lời mời<div className="input-with-icon"><Copy size={15} /><input value={roomInviteToken} onChange={(event) => setRoomInviteToken(event.target.value)} placeholder="Dán link hoặc mã lời mời" /></div></label>
              <label className="field">Mật khẩu phòng (nếu có)<div className="input-with-icon"><LockKeyhole size={15} /><input type="password" value={roomPassword} onChange={(event) => setRoomPassword(event.target.value)} placeholder="Mật khẩu phòng" /></div></label>
              <button className="button secondary full room-primary-action join-action" disabled={roomJoining || (!roomCode.trim() && !roomInviteToken.trim())} onClick={() => void joinRoom()}>
                {roomJoining ? <><LoaderCircle className="spin" size={16} /> Đang tham gia…</> : <>Tham gia phòng <LogIn size={16} /></>}
              </button>
            </section>
          </div>
          <section className="meeting-history">
            <header className="meeting-history-header">
              <div><span className="section-kicker">KHOẠNG HỌP CỦA BẠN</span><h3>Phòng đã tham gia <span className="room-count">{meetingHistoryRooms.length}</span></h3><p>Theo dõi các cuộc họp đang hoạt động và nội dung đã lưu.</p></div>
              <button className="toolbar-icon-button refresh-button" disabled={meetingHistoryLoading} onClick={() => void loadMeetingHistoryRooms()} aria-label="Làm mới danh sách" title="Làm mới"><RefreshCw size={16} className={meetingHistoryLoading ? "spin" : ""} /></button>
            </header>
            <div className="meeting-history-toolbar">
              <label className="room-search"><Search size={16} /><input value={meetingHistorySearch} onChange={(event) => setMeetingHistorySearch(event.target.value)} placeholder="Tìm theo tên hoặc mã phòng" /></label>
              <div className="room-filter-tabs" aria-label="Lọc trạng thái phòng">
                <button className={meetingHistoryFilter === "all" ? "active" : ""} onClick={() => setMeetingHistoryFilter("all")}>Tất cả</button>
                <button className={meetingHistoryFilter === "active" ? "active" : ""} onClick={() => setMeetingHistoryFilter("active")}>Đang diễn ra</button>
                <button className={meetingHistoryFilter === "ended" ? "active" : ""} onClick={() => setMeetingHistoryFilter("ended")}>Đã kết thúc</button>
              </div>
              <select className="room-sort" value={meetingHistorySort} onChange={(event) => setMeetingHistorySort(event.target.value as "newest" | "oldest")} aria-label="Sắp xếp phòng">
                <option value="newest">Mới nhất</option>
                <option value="oldest">Cũ nhất</option>
              </select>
            </div>
            {meetingHistoryLoading && meetingHistoryRooms.length === 0
              ? <div className="meeting-history-list">{[1, 2, 3].map((item) => <div className="meeting-history-skeleton" key={item}><i /><i /><i /></div>)}</div>
              : filteredMeetingHistoryRooms.length === 0
                ? <div className="room-history-empty"><div className="empty-state-icon"><Video size={22} /></div><strong>{meetingHistoryRooms.length === 0 ? "Chưa có cuộc họp nào" : "Không tìm thấy phòng phù hợp"}</strong><p>{meetingHistoryRooms.length === 0 ? "Tạo cuộc họp đầu tiên để bắt đầu làm việc cùng đội của bạn." : "Thử thay đổi từ khóa hoặc bộ lọc trạng thái."}</p>{meetingHistoryRooms.length === 0 && <button className="button primary" onClick={() => document.querySelector<HTMLInputElement>(".room-action-card input")?.focus()}><Plus size={15} /> Tạo cuộc họp mới</button>}</div>
                : <div className="meeting-history-list">{filteredMeetingHistoryRooms.map((historyRoom) => {
                  const available = !historyRoom.closedAt && new Date(historyRoom.expiresAt).getTime() > Date.now();
                  const roomStatus = !available
                    ? "Đã kết thúc"
                    : historyRoom.locked
                      ? "Đang khóa"
                      : historyRoom.status === "left"
                        ? "Đã rời"
                        : "Đang diễn ra";
                  return <article className="meeting-history-card" key={historyRoom.id}>
                    <div className="meeting-history-card-heading">
                      <div className="meeting-card-title"><div className="meeting-card-icon"><Video size={17} /></div><strong>{historyRoom.name}</strong></div>
                      <span className={`meeting-history-status${available && !historyRoom.locked ? " active" : " ended"}`}><i />{roomStatus}</span>
                    </div>
                    <div className="meeting-card-meta">
                      <span><UserRound size={13} /> {historyRoom.role === "host" ? "Host" : "Thành viên"}</span>
                      <span><Languages size={13} /> {historyRoom.roomSourceLanguage} ⇄ {historyRoom.roomTargetLanguage}</span>
                    </div>
                    <button className="meeting-code" title="Sao chép mã phòng" onClick={() => void copyText(historyRoom.code, "Đã sao chép mã phòng.")}><span>Mã phòng</span><strong>{historyRoom.code}</strong><Copy size={14} /></button>
                    <div className="meeting-card-time"><CalendarDays size={13} /> {new Date(historyRoom.createdAt).toLocaleString("vi-VN")}</div>
                    <div className="meeting-history-actions">
                      <button className="button secondary" onClick={() => void openMeetingHistoryRoom(historyRoom)}>
                        {available && !historyRoom.locked ? historyRoom.status === "left" ? "Vào lại phòng" : "Vào phòng" : "Xem nội dung"}
                      </button>
                      {historyRoom.role === "host" && <button
                        className="icon-action danger-icon"
                        disabled={deletingRoomId === historyRoom.id}
                        onClick={() => setRoomDeleteTargetId(historyRoom.id)}
                        aria-label="Xóa phòng"
                        title="Xóa phòng"
                      >{deletingRoomId === historyRoom.id ? <LoaderCircle className="spin" size={16} /> : <Trash2 size={16} />}</button>}
                    </div>
                  </article>;
                })}</div>}
          </section>
        </section>}
        {page === "room-history" && roomHistoryRoom && <section className="content-card room-history-view">
          <div className="room-history-view-heading">
            <div><span className="section-kicker">LỊCH SỬ PHÒNG HỌP</span><h2>{roomHistoryRoom.name}</h2><p>Mã {roomHistoryRoom.code} · Tin nhắn giọng nói đã gửi được lưu như chat; âm thanh và bản nhận dạng đang nhập không được lưu.</p></div>
            <div className="meeting-history-actions">
              {roomHistoryRoom.role === "host" && <button
                className="button danger"
                disabled={deletingRoomId === roomHistoryRoom.id}
                onClick={() => setRoomDeleteTargetId(roomHistoryRoom.id)}
              >{deletingRoomId === roomHistoryRoom.id ? "Đang xóa…" : "Xóa phòng"}</button>}
              <button className="button secondary" onClick={() => setPage("rooms")}>Quay lại danh sách</button>
            </div>
          </div>
          <div className="room-history-messages">
            {roomHistoryHasMore && <button className="button secondary" disabled={roomHistoryLoading} onClick={() => void loadOlderRoomHistory()}>{roomHistoryLoading ? "Đang tải…" : "Tải tin nhắn cũ hơn"}</button>}
            {roomHistoryMessages.length === 0 && !roomHistoryLoading
              ? <p className="room-history-empty">Phòng này chưa có tin nhắn chat được lưu.</p>
              : roomHistoryMessages.map((item) => <article className="room-history-message" key={item.messageId}>
                <header><span>{item.senderId === user.id ? "Bạn" : `Thành viên ${item.senderId.slice(0, 8)}`}</span><time>{new Date(item.createdAt).toLocaleString("vi-VN")}</time></header>
                <small>{item.audioSource === "system_audio" ? "Âm thanh hệ thống" : item.audioSource === "microphone" ? "Micro" : "Tin nhắn văn bản"}</small>
                <p>{formatChatTextForDisplay(item.sourceText)}</p>
                {item.translatedText && <p className="room-history-translation">{formatChatTextForDisplay(item.translatedText)}</p>}
              </article>)}
          </div>
        </section>}
        {page === "history" && <section className="content-card narrow"><span className="section-kicker">BẢN DỊCH ĐÃ LƯU</span><h2>Lịch sử dịch</h2><p>Chỉ lưu các nội dung bạn đã chủ động chọn lưu khi dịch.</p>{historyLoading ? <p>Đang tải lịch sử…</p> : history.length === 0 ? <p>Chưa có bản dịch nào được lưu.</p> : history.map((record) => <article className="history-card" key={record.id}><header><span>{record.sourceLanguage || "Tự phát hiện"} → {record.targetLanguage} · {new Date(record.createdAt).toLocaleString("vi-VN")}</span><button className="text-button reject" onClick={() => void deleteTranslation(record.id)}>Xóa</button></header><p>{record.sourceText}</p><p>{record.translatedText}</p></article>)}</section>}
        {page === "settings" && <section className="content-card narrow"><span className="section-kicker">BẢO MẬT TÀI KHOẢN</span><h2>Phiên đăng nhập đang hoạt động</h2><p>Thu hồi các phiên bạn không nhận ra hoặc không còn sử dụng. Phiên hiện tại sẽ đăng xuất ngay nếu bạn thu hồi nó.</p><button className="button secondary" disabled={sessionsLoading} onClick={() => void loadSessions()}>Làm mới danh sách</button>{sessionsLoading ? <p>Đang tải phiên đăng nhập…</p> : sessions.length === 0 ? <p>Không có phiên đăng nhập đang hoạt động.</p> : sessions.map((session) => <div className="session-card" key={session.id}><div><strong>{session.isCurrent ? "Phiên hiện tại" : "Phiên đăng nhập khác"}</strong><span>Bắt đầu: {new Date(session.createdAt).toLocaleString("vi-VN")}</span><span>Hoạt động gần nhất: {new Date(session.lastSeenAt).toLocaleString("vi-VN")}</span><span>Hết hạn: {new Date(session.expiresAt).toLocaleString("vi-VN")}</span></div><button className="button danger" onClick={() => void revokeSession(session.id)}>Thu hồi</button></div>)}<div className="account-delete"><h3>Xóa tài khoản</h3><p>Xóa tài khoản, bản dịch đã lưu, tài liệu và phòng bạn tạo. Không thể hoàn tác.</p><label className="field">Mật khẩu hiện tại<input type="password" autoComplete="current-password" value={accountPassword} onChange={(event) => setAccountPassword(event.target.value)} /></label><button className="button danger" disabled={!accountPassword} onClick={() => void deleteAccount()}>Xóa tài khoản và dữ liệu</button></div></section>}
        {page === "meeting" && room && <section className="meeting-wrap">
          <div className="meeting-info">
            <div className="meeting-room-identity">
              <span className="live-dot" />
              <strong>{room.name}</strong>
              <span className="meeting-room-code">Mã {room.code}</span>
              <button className="toolbar-icon-button" title="Sao chép mã phòng" aria-label="Sao chép mã phòng" onClick={() => void copyText(room.code, "Đã sao chép mã phòng.")}>⧉</button>
            </div>
            <div className="meeting-header-center">
              <div className="room-language-pills" aria-label="Ngôn ngữ giao tiếp">
                <label className="language-pill">
                  <span className="sr-only">Ngôn ngữ của tôi</span>
                  <select
                    value={meetingSourceLanguage}
                    disabled={languageSaving}
                    onChange={(event) => void selectMeetingLanguage(event.target.value, true)}
                  >
                    {meetingLanguagePair.map((code) => <option key={code} value={code}>{targetLanguages.find((language) => language.code === code)?.name || code}</option>)}
                  </select>
                </label>
                <button
                  type="button"
                  className="language-swap-button"
                  disabled={languageSaving || meetingSourceLanguage === "auto"}
                  onClick={() => void swapMeetingLanguages()}
                  aria-label="Đổi chiều ngôn ngữ"
                  title={meetingSourceLanguage === "auto" ? "Chọn ngôn ngữ nói để đổi chiều" : "Đổi chiều ngôn ngữ"}
                >⇄</button>
                <label className="language-pill">
                  <span className="sr-only">Ngôn ngữ dịch ra (Đối phương)</span>
                  <select
                    value={meetingTargetLanguage}
                    disabled={languageSaving}
                    onChange={(event) => void selectMeetingLanguage(event.target.value, false)}
                  >
                    {meetingLanguagePair.map((code) => <option key={code} value={code}>{targetLanguages.find((language) => language.code === code)?.name || code}</option>)}
                  </select>
                </label>
              </div>
            </div>
            <div className="meeting-actions">
              <button
                type="button"
                className={`toolbar-icon-button${systemAudioConsent ? " active" : ""}`}
                title={systemAudioConsent ? "Tắt nhận diện âm thanh hệ thống" : "Nhận diện âm thanh hệ thống"}
                aria-label={systemAudioConsent ? "Tắt nhận diện âm thanh hệ thống" : "Nhận diện âm thanh hệ thống"}
                aria-pressed={systemAudioConsent}
                disabled={!callConnected || systemAudioSaving}
                onClick={() => void toggleSystemAudioCapture()}
              >◖))</button>
              {isRoomHost && <>
                <button className="toolbar-icon-button" title="Chia sẻ link mời" aria-label="Chia sẻ link mời" onClick={() => void rotateInvite()}>↗</button>
                <button className={`toolbar-icon-button${roomLocked ? " active" : ""}`} title={roomLocked ? "Mở khóa phòng" : "Khóa phòng"} aria-label={roomLocked ? "Mở khóa phòng" : "Khóa phòng"} onClick={() => void toggleRoomLock()}>{roomLocked ? "▣" : "▢"}</button>
              </>}
              <button
                type="button"
                className={`toolbar-icon-button meeting-panel-toggle${showLiveKit ? " active" : ""}`}
                title={showLiveKit ? "Ẩn khung LiveKit" : "Hiện khung LiveKit (cuộc gọi vẫn tiếp tục khi ẩn)"}
                aria-label={showLiveKit ? "Ẩn khung LiveKit" : "Hiện khung LiveKit"}
                aria-pressed={showLiveKit}
                disabled={showLiveKit && !showRoomChat}
                onClick={() => setShowLiveKit((visible) => !visible)}
              >▣</button>
              <button
                type="button"
                className={`toolbar-icon-button meeting-panel-toggle${showRoomChat ? " active" : ""}`}
                title={showRoomChat ? "Ẩn chat" : "Hiện chat"}
                aria-label={showRoomChat ? "Ẩn chat" : "Hiện chat"}
                aria-pressed={showRoomChat}
                disabled={showRoomChat && !showLiveKit}
                onClick={() => setShowRoomChat((visible) => !visible)}
              >▤</button>
              <button className="toolbar-icon-button" title="Cài đặt phòng" aria-label="Cài đặt phòng" onClick={() => setRoomSettingsOpen(true)}>⚙</button>
              {(!roomToken || !showLiveKit) && <button className="button danger toolbar-end-button" onClick={() => void leaveRoom()}>{isRoomHost ? "Kết thúc" : "Rời phòng"}</button>}
            </div>
          </div>
          {isRoomHost && pendingMembers.some((member) => !dismissedLobbyMemberIds.includes(member.userId)) && !roomSettingsOpen &&
          <aside className="lobby-request-popup" role="region" aria-label="Yêu cầu tham gia phòng" aria-live="polite">
            <header>
              <div><strong>Có người xin vào phòng</strong><small>{pendingMembers.filter((member) => !dismissedLobbyMemberIds.includes(member.userId)).length} yêu cầu đang chờ bạn xác nhận</small></div>
              <button
                type="button"
                className="toolbar-icon-button"
                aria-label="Ẩn yêu cầu tham gia"
                onClick={() => setDismissedLobbyMemberIds((current) => [
                  ...new Set([...current, ...pendingMembers.map((member) => member.userId)])
                ])}
              >×</button>
            </header>
            <div className="lobby-request-list">
              {pendingMembers
                .filter((member) => !dismissedLobbyMemberIds.includes(member.userId))
                .map((member) => <div className="lobby-request" key={member.userId}>
                <div><strong>Thành viên · {member.userId.slice(0, 8)}</strong><time>{new Date(member.joinedAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}</time></div>
                <div className="lobby-request-actions">
                  <button className="button primary" disabled={lobbyDecisionUserId !== null} onClick={() => void decideLobbyMember(member.userId, "approve")}>{lobbyDecisionUserId === member.userId ? "Đang xử lý…" : "Duyệt"}</button>
                  <button className="button secondary reject" disabled={lobbyDecisionUserId !== null} onClick={() => void decideLobbyMember(member.userId, "reject")}>Từ chối</button>
                </div>
              </div>)}
            </div>
          </aside>}
          {roomSettingsOpen && <>
            <button className="room-settings-backdrop" aria-label="Đóng cài đặt phòng" onClick={() => setRoomSettingsOpen(false)} />
            <aside className="room-settings-drawer" aria-label="Cài đặt phòng">
              <header>
                <div><strong>Cài đặt phòng</strong><small>Âm thanh, thành viên và quyền riêng tư</small></div>
                <button className="toolbar-icon-button" title="Đóng cài đặt" aria-label="Đóng cài đặt" onClick={() => setRoomSettingsOpen(false)}>×</button>
              </header>
            <div className="room-settings-body">
              {isRoomHost && <form className="room-rename-form" onSubmit={(event) => { event.preventDefault(); void renameRoom(); }}>
                <label className="field">Tên phòng họp<input value={roomNameDraft} maxLength={100} onChange={(event) => setRoomNameDraft(event.target.value)} /></label>
                <button className="button secondary" type="submit" disabled={roomNameSaving || !roomNameDraft.trim()}>{roomNameSaving ? "Đang lưu…" : "Đổi tên phòng"}</button>
              </form>}
              {isRoomHost && <section className="room-realtime-setting">
                <strong>Nhận dạng giọng nói cho cả phòng</strong>
                <p>Consent từ bất kỳ thành viên nào sẽ tự bật xử lý realtime. Host có thể tắt xử lý cho cả phòng; mỗi thành viên vẫn có thể rút consent riêng bất cứ lúc nào.</p>
                <button
                  type="button"
                  className={`button ${room.realtimeEnabled ? "danger" : "secondary"}`}
                  disabled={speechToggleSaving || (!realtimeAvailable && !room.realtimeEnabled)}
                  aria-pressed={Boolean(room.realtimeEnabled)}
                  onClick={() => void toggleRoomRealtime()}
                >{speechToggleSaving ? "Đang cập nhật…" : room.realtimeEnabled ? "Tắt nhận dạng cho phòng" : "Bật nhận dạng cho phòng"}</button>
                {!realtimeAvailable && !room.realtimeEnabled && <span className="room-settings-empty">Chưa cấu hình Gemini API key.</span>}
              </section>}
              {isRoomHost && <div className="room-admin">
                <section>
                  <strong>Yêu cầu đang chờ ({pendingMembers.length})</strong>
                  {pendingMembers.length === 0 && <span className="room-settings-empty">Không có yêu cầu đang chờ.</span>}
                  {pendingMembers.map((member) => <div className="room-member" key={member.userId}>
                    <span>{member.userId}</span>
                    <button className="text-button" disabled={lobbyDecisionUserId !== null} onClick={() => void decideLobbyMember(member.userId, "approve")}>Duyệt</button>
                    <button className="text-button reject" disabled={lobbyDecisionUserId !== null} onClick={() => void decideLobbyMember(member.userId, "reject")}>Từ chối</button>
                  </div>)}
                </section>
                <section>
                  <strong>Thành viên ({roomMembers.length})</strong>
                  {roomMembers.filter((member) => member.role !== "host").map((member) => <div className="room-member" key={member.userId}>
                    <span>{member.userId}</span>
                    <button className="text-button reject" onClick={() => void kickMember(member.userId)}>Loại</button>
                  </div>)}
                </section>
              </div>}
              {isRoomHost && <button
                type="button"
                className="button danger"
                disabled={deletingRoomId === room.id}
                onClick={() => void deleteRoom(room.id)}
              >{deletingRoomId === room.id ? "Đang xóa…" : "Xóa vĩnh viễn phòng"}</button>}
              <div className="privacy-warning">Media cuộc gọi đi qua hạ tầng LiveKit; cuộc gọi không có mã hóa đầu cuối (E2EE). Khi đồng ý, âm thanh được gửi tới Gemini để nhận dạng. Âm thanh và bản nháp chưa gửi không được lưu; tin nhắn đã gửi được lưu trong lịch sử phòng và dịch theo tùy chọn ngôn ngữ của từng thành viên.</div>
            </div>
            </aside>
          </>}
          <div
            className={`meeting-call-layout${!showRoomChat ? " video-only" : ""}${!showLiveKit ? " chat-only" : ""}${isResizingMeetingPanels ? " is-resizing" : ""}`}
            style={{
              "--meeting-chat-width": `${meetingChatWidth}%`,
              "--meeting-video-height": `${meetingVideoHeight}fr`,
              "--meeting-chat-height": `${100 - meetingVideoHeight}fr`
            } as React.CSSProperties}
          >
            <section className={`meeting-call-panel${showLiveKit ? "" : " is-hidden"}`} aria-label="Cuộc gọi video">
              {roomToken ? <div className="meeting-livekit">
                <LiveKitRoom
                  token={roomToken}
                  serverUrl={roomUrl}
                  connect={true}
                  video={cameraEnabled}
                  audio={microphoneEnabled}
                  onError={(error) => setMessage(error.message)}
                  onConnected={() => setCallConnected(true)}
                  onDisconnected={() => void handleCallDisconnected()}
                >
                  <RoomAudioCaptureBridge
                    ref={systemAudioCaptureRef}
                    roomId={room?.id || ""}
                    getEventTicket={getRoomEventTicket}
                    onEnded={() => void handleSystemAudioEnded()}
                    onError={(error) => setMessage(error instanceof Error ? error.message : "Không thể dừng chia sẻ âm thanh hệ thống.")}
                  />
                  <MeetingMediaStage />
                  <MeetingMediaControls
                    onMicrophoneChange={handleMicrophoneChange}
                    onMicrophoneError={(error) => setMessage(`Không thể bật mic LiveKit: ${error.message}`)}
                    onCameraChange={setCameraEnabled}
                    onChat={() => {
                      setShowRoomChat(true);
                      window.requestAnimationFrame(() => chatComposerRef.current?.focus());
                    }}
                    onLeave={() => void leaveRoom()}
                  />
                </LiveKitRoom>
              </div> : <div className="meeting-call-standby">
                <div className="meeting-local-avatar" aria-hidden="true">{user.email.slice(0, 1).toUpperCase()}</div>
                <strong>Cuộc họp đang ở chế độ chat</strong>
                <span>Bật video để kết nối với mọi người trong phòng.</span>
                <button
                  type="button"
                  className="button primary meeting-start-call"
                  disabled={mediaConnecting}
                  onClick={() => void enableRoomMedia()}
                >{mediaConnecting ? "Đang kết nối…" : "Bắt đầu video call"}</button>
              </div>}
            </section>
            {showLiveKit && showRoomChat && <div
              className="meeting-panel-divider"
              role="separator"
              aria-label="Thay đổi kích thước khung video và chat"
              aria-orientation={isNarrowMeetingLayout ? "horizontal" : "vertical"}
              aria-valuemin={isNarrowMeetingLayout ? 30 : 25}
              aria-valuemax={isNarrowMeetingLayout ? 70 : 55}
              aria-valuenow={isNarrowMeetingLayout ? meetingVideoHeight : meetingChatWidth}
              aria-valuetext={isNarrowMeetingLayout ? `Khung video cao ${meetingVideoHeight}%` : `Khung chat rộng ${meetingChatWidth}%`}
              tabIndex={0}
              onPointerDown={beginMeetingPanelResize}
              onPointerMove={moveMeetingPanelResize}
              onPointerUp={endMeetingPanelResize}
              onPointerCancel={endMeetingPanelResize}
              onKeyDown={adjustMeetingPanelSize}
            />}
            <section className={`room-chat${showRoomChat ? "" : " is-hidden"}`}>
            <header>
              <span className="room-chat-language">Dịch tự động: {meetingSourceLanguage.toUpperCase()} ⇄ {meetingTargetLanguage.toUpperCase()}</span>
              <span className={`room-chat-status ${roomChatStatus}`}>
                <i />
                {roomChatStatus === "connected" ? "Đã kết nối" : roomChatStatus === "connecting" ? "Đang kết nối…" : "Mất kết nối"}
                {roomChatStatus === "disconnected" && <button type="button" className="text-button room-chat-retry" onClick={() => setChatReconnectAttempt((attempt) => attempt + 1)}>Thử lại</button>}
              </span>
            </header>
            <div
              className="room-chat-feed"
              aria-live="polite"
              ref={roomChatFeedRef}
              onScroll={(event) => {
                const feed = event.currentTarget;
                chatUserScrolledUpRef.current = feed.scrollHeight - feed.scrollTop - feed.clientHeight > 80;
              }}
            >
              {roomChat.length === 0 && roomSpeechTranscripts.length === 0
                ? <div className="room-chat-empty">
                  <span className="room-chat-empty-icon" aria-hidden="true">⌁</span>
                  <strong>Phòng họp đã sẵn sàng</strong>
                  <span>Bắt đầu cuộc trò chuyện bằng một lời chào.</span>
                  <div className="room-chat-suggestions">
                    {["Xin chào, bạn nghe rõ không?", "Chúng ta bắt đầu nhé"].map((suggestion) =>
                      <button
                        key={suggestion}
                        type="button"
                        disabled={chatSending || roomChatStatus !== "connected"}
                        onClick={() => void sendRoomChat(suggestion)}
                      >{suggestion}</button>
                    )}
                  </div>
                </div>
                : <>
                  {roomChatHasMore && <button
                    type="button"
                    className="room-chat-load-older"
                    disabled={roomChatLoadingOlder}
                    onClick={() => void loadOlderRoomChat()}
                  >{roomChatLoadingOlder ? "Đang tải tin nhắn cũ…" : "Tải tin nhắn cũ hơn"}</button>}
                  {roomChat.map((item) => {
                  const isOwnMessage = item.senderId === user.id;
                  const sameLanguage = Boolean(item.sourceLanguage && item.targetLanguage) &&
                    item.sourceLanguage?.split("-")[0].toLowerCase() === item.targetLanguage?.split("-")[0].toLowerCase();
                  const unchanged = !isOwnMessage && (sameLanguage || item.sourceText.trim() === item.translatedText?.trim());
                  return <article className={`room-chat-message${isOwnMessage ? " own" : unchanged ? " same-language" : ""}`} key={item.messageId}>
                    <div className="room-chat-message-meta">
                      <strong>{item.senderId === user.id ? "Bạn" : item.senderId ? `Thành viên ${item.senderId.slice(0, 8)}` : "Thành viên"}</strong>
                      <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}</time>
                    </div>
                    <div className="room-chat-copy original">
                      <small>
                        {item.audioSource === "system_audio" ? "Âm thanh hệ thống" : item.audioSource === "microphone" ? "Micro" : "Tin nhắn"}
                        {" · "}
                        {isOwnMessage ? "Tin nhắn gốc của bạn" : `Tin nhắn gốc${item.sourceLanguage ? ` · ${sourceLanguages.find((language) => language.code === item.sourceLanguage)?.name || item.sourceLanguage.toUpperCase()}` : ""}`}
                      </small>
                      <p>{formatChatTextForDisplay(item.sourceText)}</p>
                    </div>
                    {!unchanged && item.translatedText && item.targetLanguage && <div className="room-chat-copy translated">
                      <small>{isOwnMessage ? "Bản dịch gửi đi" : "Bản dịch"} · {targetLanguages.find((language) => language.code === item.targetLanguage)?.name || item.targetLanguage.toUpperCase()}</small>
                      <p>{formatChatTextForDisplay(item.translatedText)}</p>
                    </div>}
                    {item.translationStatus === "pending" && <div className="room-chat-translation-state" role="status">Đang dịch…</div>}
                    {item.translationStatus === "failed" && <div className="room-chat-translation-state failed" role="status">Chưa dịch được. Tin nhắn gốc vẫn được lưu.</div>}
                    <div className="room-chat-message-actions">
                      <button
                        type="button"
                        title="Nghe phát âm"
                        aria-label="Nghe phát âm"
                        onClick={() => speakRoomMessage(item)}
                      >♫</button>
                      <button
                        type="button"
                        title="Sao chép nội dung"
                        aria-label="Sao chép nội dung"
                        onClick={() => void copyText(
                          isOwnMessage ? item.sourceText : item.translatedText || item.sourceText,
                          "Đã sao chép tin nhắn."
                        )}
                      >⧉</button>
                    </div>
                  </article>;
                  })}
                  {roomSpeechTranscripts
                    .filter((transcript) => transcript.status === "translating")
                    .map((transcript) =>
                    <article
                      className={`room-chat-message speech-draft${transcript.speakerId === user.id ? " own" : ""}`}
                      key={`speech-${transcript.utteranceId}`}
                      aria-label={transcript.status === "translating" ? "Tin nhắn đang được dịch" : "Tin nhắn đang được nhận dạng"}
                    >
                      <div className="room-chat-message-meta">
                        <strong>{transcript.speakerId === user.id ? "Bạn" : `Thành viên ${transcript.speakerId.slice(0, 8)}`}</strong>
                        <time dateTime={transcript.createdAt}>{new Date(transcript.createdAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}</time>
                      </div>
                      <div className="room-chat-copy original">
                        <small>
                          {transcript.audioSource === "system_audio" ? "Âm thanh hệ thống" : "Micro"}
                          {" · "}
                          {transcript.isFinal ? "đang chờ gửi" : "đang nghe"}
                        </small>
                        <p>{formatChatTextForDisplay(transcript.sourceText)}</p>
                      </div>
                      {transcript.status === "translating" && <div className="room-chat-translation-state" role="status">Đang dịch…</div>}
                    </article>
                    )}
                  {roomSpeechTranscripts
                    .filter((transcript) => transcript.status === "recognizing")
                    .map((transcript) =>
                    <article
                      className={`room-chat-message speech-draft${transcript.speakerId === user.id ? " own" : ""}`}
                      key={`speech-${transcript.utteranceId}`}
                      aria-label="Tin nhắn đang được nhận dạng"
                    >
                      <div className="room-chat-message-meta">
                        <strong>{transcript.speakerId === user.id ? "Bạn" : `Thành viên ${transcript.speakerId.slice(0, 8)}`}</strong>
                        <time dateTime={transcript.createdAt}>{new Date(transcript.createdAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}</time>
                      </div>
                      <div className="room-chat-copy original">
                        <small>
                          {transcript.audioSource === "system_audio" ? "Âm thanh hệ thống" : "Micro"}
                          {" · "}
                          đang nghe
                        </small>
                        <p>{formatChatTextForDisplay(transcript.sourceText)}</p>
                      </div>
                    </article>
                    )}
                </>}
            </div>
            <form className="room-chat-compose" onSubmit={(event) => { event.preventDefault(); void sendRoomChat(); }}>
              <div className="room-chat-composer">
                <button
                  type="button"
                  className={`composer-icon-button${sttConsent ? " active" : ""}`}
                  title={sttConsent ? "Tắt nhận dạng giọng nói từ mic" : "Bật nhận dạng giọng nói từ mic"}
                  aria-label={sttConsent ? "Tắt nhận dạng giọng nói từ mic" : "Bật nhận dạng giọng nói từ mic"}
                  aria-pressed={sttConsent}
                  disabled={speechToggleSaving || !callConnected || !microphoneEnabled}
                  onClick={() => void toggleSpeechRecognition()}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="9" y="3" width="6" height="12" rx="3" />
                    <path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" />
                  </svg>
                </button>
              <textarea
                ref={chatComposerRef}
                value={chatDraft}
                maxLength={2000}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void sendRoomChat();
                  }
                }}
                onChange={(event) => {
                  setChatDraft(event.target.value);
                  event.currentTarget.style.height = "auto";
                  event.currentTarget.style.height = `${Math.min(event.currentTarget.scrollHeight, 160)}px`;
                }}
                placeholder="Viết tin nhắn của bạn…"
                aria-label="Tin nhắn trong phòng"
                required
              />
                <div className="composer-footer">
                  <span>
                    {speechToggleSaving
                      ? "Đang cập nhật nhận dạng giọng nói…"
                      : !callConnected
                        ? "Bắt đầu video call để dùng nhận dạng giọng nói"
                        : !microphoneEnabled
                          ? "Bật mic để nhận dạng giọng nói"
                          : sttConsent
                            ? room.realtimeEnabled
                              ? "Đang nhận dạng giọng nói từ mic"
                              : "Đã bật mic · bật nhận dạng để bắt đầu"
                            : "Bật nhận dạng giọng nói từ mic"}
                    {" · "}
                    {targetLanguages.find((language) => language.code === meetingTargetLanguage)?.name || meetingTargetLanguage.toUpperCase()}
                    {" · Ctrl/Cmd+Enter gửi"}
                  </span>
                  <button
                    className="composer-send-button"
                    title={chatSending ? "Đang gửi" : "Gửi tin nhắn"}
                    aria-label="Gửi tin nhắn"
                    disabled={!chatDraft.trim() || chatSending || roomChatStatus !== "connected"}
                  >{chatSending ? "…" : "➤"}</button>
                </div>
              </div>
            </form>
            </section>
          </div>
        </section>}
      </main>
    </div>
  );
}

function AuthScreen({ onAuth, onForgot, busy, message }: { onAuth: (mode: "login" | "register", email: string, password: string) => Promise<void>; onForgot: (email: string) => Promise<void>; busy: boolean; message: string }) {
  const [mode, setMode] = useState<"login" | "register" | "forgot">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  return <main className="auth-page"><div className="auth-backdrop" /><section className="auth-card"><div className="brand auth-brand"><span className="brand-icon">T</span><span>Trans Meet</span></div><span className="section-kicker">GIAO TIẾP KHÔNG GIỚI HẠN</span><h1>{mode === "login" ? "Chào mừng trở lại" : mode === "register" ? "Tạo tài khoản của bạn" : "Khôi phục mật khẩu"}</h1><p>Dịch tin nhắn, tài liệu và trò chuyện cùng nhau.</p><form onSubmit={(event) => { event.preventDefault(); if (mode === "forgot") void onForgot(email); else void onAuth(mode, email, password); }}><label className="field">Email<input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>{mode !== "forgot" && <label className="field">Mật khẩu<input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={12} required value={password} onChange={(event) => setPassword(event.target.value)} /><small>Tối thiểu 12 ký tự</small></label>}<button className="button primary full" disabled={busy}>{busy ? "Đang xử lý…" : mode === "login" ? "Đăng nhập" : mode === "register" ? "Tạo tài khoản" : "Gửi hướng dẫn"} <span>→</span></button></form>{mode === "login" && <div className="auth-switch"><button className="text-button" onClick={() => setMode("forgot")}>Quên mật khẩu?</button></div>}{message && <div className="notice">{message}</div>}<div className="auth-switch">{mode === "login" ? "Chưa có tài khoản?" : "Quay lại đăng nhập?"} <button className="text-button" onClick={() => setMode(mode === "login" ? "register" : "login")}>{mode === "login" ? "Đăng ký" : "Đăng nhập"}</button></div><small className="auth-privacy">Thông tin đăng nhập được bảo vệ bằng session cookie HttpOnly.</small></section></main>;
}

function ActionScreen({ type }: { type: "verify" | "reset" }) {
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("Đang xác minh yêu cầu…");
  const [csrfToken, setCsrfToken] = useState("");
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token") || "";

  useEffect(() => {
    let active = true;
    void (async () => {
      let csrf = "";
      try {
        const response = await fetch(`${API}/auth/csrf`, { credentials: "include" });
        if (response.ok) {
          const result = await response.json() as { csrfToken: string };
          csrf = result.csrfToken;
          if (active) setCsrfToken(csrf);
        }
      } catch {
        csrf = "";
      }
      if (type === "verify") {
        try {
          const response = await fetch(`${API}/auth/verify-email`, {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json", ...(csrf ? { "X-CSRF-Token": csrf } : {}) },
            body: JSON.stringify({ token })
          });
          if (active) setMessage(response.ok ? "Email đã được xác minh. Bạn có thể đăng nhập." : "Liên kết xác minh không hợp lệ hoặc đã hết hạn.");
        } catch {
          if (active) setMessage("Không thể xác minh email.");
        }
      } else if (active) {
        setMessage("Nhập mật khẩu mới để tiếp tục.");
      }
    })();
    return () => { active = false; };
  }, [type, token]);

  async function reset(event: React.FormEvent) {
    event.preventDefault();
    const response = await fetch(`${API}/auth/reset-password`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}) },
      body: JSON.stringify({ token, password })
    });
    setMessage(response.ok ? "Mật khẩu đã được cập nhật. Hãy đăng nhập lại." : "Không thể đặt lại mật khẩu. Kiểm tra liên kết và thử lại.");
  }

  return <main className="auth-page"><section className="auth-card"><div className="brand auth-brand"><span className="brand-icon">T</span><span>Trans Meet</span></div><h1>{type === "verify" ? "Xác minh email" : "Đặt lại mật khẩu"}</h1><p>{message}</p>{type === "reset" && <form onSubmit={(event) => void reset(event)}><label className="field">Mật khẩu mới<input type="password" minLength={12} maxLength={128} required value={password} onChange={(event) => setPassword(event.target.value)} /></label><button className="button primary full">Cập nhật mật khẩu</button></form>}<a className="text-button" href="/">Quay lại đăng nhập</a></section></main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
