import {
  AgentSessionEventTypes,
  AgentSession,
  AutoSubscribe,
  AudioInput,
  ServerOptions,
  cli,
  defineAgent,
  voice,
  type JobContext
} from "@livekit/agents";
import * as google from "@livekit/agents-plugin-google";
import {
  RoomEvent,
  AudioStream,
  RemoteAudioTrack,
  TrackSource,
  type RemoteTrackPublication,
  type Room
} from "@livekit/rtc-node";
import { ReadableStream as NodeReadableStream } from "node:stream/web";
import { Redis } from "ioredis";
import {
  SPEECH_CHAT_MAX_MESSAGE_LENGTH,
  SPEECH_CHAT_STREAM_CHUNK_LENGTH,
  createSpeechSilenceDebouncer,
  createSpeechTranscriptBuffer,
  getGeminiSttLanguage,
  splitFinalizedSpeechMessage,
  type SpeechTranslationEvent,
  type SpeechTranscriptEvent
} from "./speech-chat.js";
import { createNoiseFilter, NoiseFilterUnavailableError } from "./noise-filter.js";
import { fileURLToPath } from "node:url";

const redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
  maxRetriesPerRequest: null,
  enableReadyCheck: false
});
const agentName = process.env.LIVEKIT_AGENT_NAME || "transmeet-captions";
const sttModel = process.env.GEMINI_STT_MODEL || "gemini-3.5-transcribe-live";
const apiInternalUrl = (process.env.API_INTERNAL_URL || "http://api:4000").replace(/\/$/, "");
const internalApiToken = process.env.INTERNAL_API_TOKEN || "";

type AgentMemberState = {
  livekitIdentity: string;
  userId: string;
  sttConsent: boolean;
  systemAudioConsent: boolean;
  noiseFilterEnabled: boolean;
  sourceLanguage: string | null;
  targetLanguage: string;
};

type SpeechAudioSource = "microphone" | "system_audio";

class LiveKitTrackAudioInput extends AudioInput {
  constructor(track: RemoteAudioTrack, noiseFilter?: Awaited<ReturnType<typeof createNoiseFilter>>) {
    super();
    const reader = new AudioStream(track, noiseFilter
      ? {
          sampleRate: 48_000,
          numChannels: 1,
          frameSizeMs: 10,
          noiseCancellation: noiseFilter
        }
      : { sampleRate: 16_000, numChannels: 1 }).getReader();
    this.multiStream.addInputStream(new NodeReadableStream({
      async pull(controller) {
        try {
          const { value, done } = await reader.read();
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (error) {
          controller.error(error);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      }
    }));
  }
}

type AgentRoomState = {
  active: boolean;
  members: AgentMemberState[];
};

async function getRoomState(roomId: string): Promise<AgentRoomState> {
  if (!internalApiToken) throw new Error("INTERNAL_API_TOKEN is required to read room state.");
  const response = await fetch(
    `${apiInternalUrl}/api/v1/internal/agent/rooms/${encodeURIComponent(roomId)}`,
    { headers: { "X-Internal-Token": internalApiToken } }
  );
  if (!response.ok) throw new Error(`Room state request failed with status ${response.status}.`);
  return await response.json() as AgentRoomState;
}

function getAudioPublication(
  room: Room,
  identity: string,
  audioSource: SpeechAudioSource
): RemoteTrackPublication | undefined {
  const source = audioSource === "microphone"
    ? TrackSource.SOURCE_MICROPHONE
    : TrackSource.SOURCE_SCREENSHARE_AUDIO;
  const participant = room.remoteParticipants.get(identity);
  return [...(participant?.trackPublications.values() || [])]
    .find((track) => track.source === source);
}

async function publishSpeechError(
  roomId: string,
  livekitIdentity: string,
  utteranceId: string | undefined,
  code: string
): Promise<void> {
  try {
    const state = await getRoomState(roomId);
    const speaker = state.members.find((member) => member.livekitIdentity === livekitIdentity);
    if (!speaker) return;
    await redis.publish(`room:${roomId}:events`, JSON.stringify({
      type: "speech-error",
      speakerId: speaker.userId,
      ...(utteranceId ? { utteranceId } : {}),
      code
    }));
  } catch (error) {
    console.error(JSON.stringify({
      event: "speech_error_publish_failed",
      roomId,
      error: error instanceof Error ? error.name : "unknown"
    }));
  }
}

async function publishSpeechTranscript(
  roomId: string,
  livekitIdentity: string,
  audioSource: SpeechAudioSource,
  event: SpeechTranscriptEvent
): Promise<void> {
  const state = await getRoomState(roomId);
  const speaker = state.members.find(member =>
    member.livekitIdentity === livekitIdentity &&
    (audioSource === "microphone" ? member.sttConsent : member.systemAudioConsent)
  );
  if (!state.active || !speaker) return;
  await redis.publish(`room:${roomId}:events`, JSON.stringify({
    ...event,
    speakerId: speaker.userId,
    audioSource
  }));
}

async function publishSpeechTranslation(
  roomId: string,
  livekitIdentity: string,
  audioSource: SpeechAudioSource,
  utteranceId: string,
  sourceText: string
): Promise<void> {
  const state = await getRoomState(roomId);
  const speaker = state.members.find(member =>
    member.livekitIdentity === livekitIdentity &&
    (audioSource === "microphone" ? member.sttConsent : member.systemAudioConsent)
  );
  if (!state.active || !speaker) return;
  const event: SpeechTranslationEvent = {
    type: "speech-translation",
    speakerId: speaker.userId,
    audioSource,
    utteranceId,
    sourceText,
    createdAt: new Date().toISOString()
  };
  await redis.publish(`room:${roomId}:events`, JSON.stringify(event));
}

async function sendSpeechMessage(
  roomId: string,
  livekitIdentity: string,
  audioSource: SpeechAudioSource,
  utteranceId: string,
  text: string
): Promise<void> {
  if (!internalApiToken) throw new Error("INTERNAL_API_TOKEN is required to send speech chat.");
  const response = await fetch(
    `${apiInternalUrl}/api/v1/internal/agent/rooms/${encodeURIComponent(roomId)}/chat`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Internal-Token": internalApiToken
      },
      body: JSON.stringify({ livekitIdentity, utteranceId, text, audioSource })
    }
  );
  if (response.ok) return;

  let code = response.status === 503 ? "PROVIDER_NOT_CONFIGURED" : "PROVIDER_UNAVAILABLE";
  const responseText = await response.text();
  if (responseText) {
    try {
      const body = JSON.parse(responseText) as { error?: { code?: unknown } };
      if (typeof body.error?.code === "string") code = body.error.code;
    } catch {
      // The API may return a non-JSON error body; the status-based code remains actionable.
    }
  }
  throw new Error(code);
}

async function startSpeakerSession(
  roomId: string,
  livekitIdentity: string,
  audioSource: SpeechAudioSource,
  sourceLanguage: string | null,
  noiseFilterEnabled: boolean,
  room: Room,
  onTranscriptFailure: (error: unknown, utteranceId?: string) => void
): Promise<{
  session: AgentSession;
  publication: RemoteTrackPublication;
  silenceDebouncer: ReturnType<typeof createSpeechSilenceDebouncer>;
  sourceLanguage: string | null;
  noiseFilterEnabled: boolean;
  audioSource: SpeechAudioSource;
} | null> {
  const publication = getAudioPublication(room, livekitIdentity, audioSource);
  if (!publication) return null;
  publication.setSubscribed(true);
  if (!(publication.track instanceof RemoteAudioTrack)) return null;
  let noiseFilter: Awaited<ReturnType<typeof createNoiseFilter>> | undefined;
  if (noiseFilterEnabled) {
    try {
      noiseFilter = await createNoiseFilter();
    } catch (error) {
      publication.setSubscribed(false);
      throw error;
    }
  }
  const session = new AgentSession({
    stt: new google.beta.GeminiSTT({
      apiKey: process.env.GEMINI_API_KEY,
      model: sttModel,
      language: getGeminiSttLanguage(sourceLanguage)
    })
  });
  session.input.audio = new LiveKitTrackAudioInput(publication.track, noiseFilter);
  const transcriptBuffer = createSpeechTranscriptBuffer(livekitIdentity, audioSource);
  let transcriptPublishQueue = Promise.resolve();
  const queueSpeechMessage = (finalized: { utteranceId: string; sourceText: string }) => {
    const queued = transcriptPublishQueue.then(async () => {
      await publishSpeechTranslation(
        roomId, livekitIdentity, audioSource, finalized.utteranceId, finalized.sourceText
      );
      await sendSpeechMessage(
        roomId, livekitIdentity, audioSource, finalized.utteranceId, finalized.sourceText
      );
    });
    transcriptPublishQueue = queued.catch((error: unknown) =>
      onTranscriptFailure(error, finalized.utteranceId)
    );
  };
  const silenceDebouncer = createSpeechSilenceDebouncer(() => {
    const finalized = transcriptBuffer.finalize();
    if (!finalized) return;
    for (const message of splitFinalizedSpeechMessage(finalized, SPEECH_CHAT_MAX_MESSAGE_LENGTH)) {
      queueSpeechMessage(message);
    }
  });
  session.on(AgentSessionEventTypes.UserInputTranscribed, (event) => {
    const transcript = event.transcript.trim();
    if (!transcript) return;
    let transcriptEvent = transcriptBuffer.update(event.itemId, transcript, event.isFinal);
    const partial = event.isFinal
      ? null
      : transcriptBuffer.takePartialChunks(event.itemId, SPEECH_CHAT_STREAM_CHUNK_LENGTH);
    if (partial?.transcript) transcriptEvent = partial.transcript;
    const publish = transcriptPublishQueue.then(() =>
      publishSpeechTranscript(roomId, livekitIdentity, audioSource, transcriptEvent)
    );
    transcriptPublishQueue = publish.catch((error: unknown) =>
      onTranscriptFailure(error, transcriptEvent.utteranceId)
    );
    if (event.isFinal) {
      for (const message of transcriptBuffer.takeFinalizedChunks(SPEECH_CHAT_MAX_MESSAGE_LENGTH)) {
        queueSpeechMessage(message);
      }
    } else if (partial) {
      for (const message of partial.chunks) queueSpeechMessage(message);
    }
    silenceDebouncer.reset();
  });
  session.on(AgentSessionEventTypes.Error, () => {
    console.error(JSON.stringify({ event: "realtime_session_error", roomId }));
    void publishSpeechError(roomId, livekitIdentity, undefined, "PROVIDER_UNAVAILABLE");
  });
  try {
    await session.start({
      agent: voice.Agent.create({
        instructions: "Transcribe only; do not generate a spoken response.",
        llm: null,
        tts: null
      }),
      room,
      inputOptions: {
        participantIdentity: livekitIdentity,
        audioEnabled: true,
        textEnabled: false,
        closeOnDisconnect: true
      },
      outputOptions: { audioEnabled: false, transcriptionEnabled: false },
      record: false
    });
    return { session, publication, silenceDebouncer, sourceLanguage, noiseFilterEnabled, audioSource };
  } catch (error) {
    silenceDebouncer.cancel();
    publication.setSubscribed(false);
    await session.close();
    throw error;
  }
}

async function stopSpeakerSession(active: {
  session: AgentSession;
  publication: RemoteTrackPublication;
  silenceDebouncer: ReturnType<typeof createSpeechSilenceDebouncer>;
  audioSource: SpeechAudioSource;
}): Promise<void> {
  active.silenceDebouncer.cancel();
  active.publication.setSubscribed(false);
  await active.session.close();
}

async function runAgent(ctx: JobContext): Promise<void> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is required for realtime speech processing.");
  }
  await ctx.connect(undefined, AutoSubscribe.SUBSCRIBE_NONE);
  const roomId = ctx.room.name;
  if (!roomId) throw new Error("LiveKit room name is required.");

  const controlChannel = `room:${roomId}:control`;
  const control = redis.duplicate();
  await control.subscribe(controlChannel);
  const sessions = new Map<string, {
    session: AgentSession;
    publication: RemoteTrackPublication;
    silenceDebouncer: ReturnType<typeof createSpeechSilenceDebouncer>;
    sourceLanguage: string | null;
    noiseFilterEnabled: boolean;
    audioSource: SpeechAudioSource;
  }>();
  const failedNoiseFilterSessions = new Map<string, RemoteTrackPublication>();
  let reconciling = false;
  const reportFailure = (roomId: string, livekitIdentity: string) => (error: unknown, utteranceId?: string) => {
    const code = error instanceof Error ? error.message : "PROVIDER_UNAVAILABLE";
    console.error(JSON.stringify({
      event: "speech_chat_failed",
      roomId,
      error: code
    }));
    void publishSpeechError(roomId, livekitIdentity, utteranceId, code);
  };
  const reconcile = async () => {
    if (reconciling) return;
    reconciling = true;
    try {
      const state = await getRoomState(roomId);
      const activeTracks = state.active
        ? state.members.flatMap((member) => [
            ...(member.sttConsent
              ? [{ member, audioSource: "microphone" as const }]
              : []),
            ...(member.systemAudioConsent
              ? [{ member, audioSource: "system_audio" as const }]
              : [])
          ]).filter(({ member }) => ctx.room.remoteParticipants.has(member.livekitIdentity))
        : [];
      const activePublications = new Map(
        activeTracks.flatMap(({ member, audioSource }) => {
          const publication = getAudioPublication(ctx.room, member.livekitIdentity, audioSource);
          const sessionKey = `${member.livekitIdentity}:${audioSource}`;
          return publication
            ? [[sessionKey, { member, audioSource, publication }] as const]
            : [];
        })
      );
      for (const [sessionKey, publication] of failedNoiseFilterSessions) {
        const current = activePublications.get(sessionKey);
        if (
          !current ||
          !current.member.noiseFilterEnabled ||
          current.publication !== publication
        ) failedNoiseFilterSessions.delete(sessionKey);
      }
      for (const [sessionKey, active] of sessions) {
        const current = activePublications.get(sessionKey);
        if (
          current?.publication === active.publication &&
          current.member.sourceLanguage === active.sourceLanguage &&
          current.member.noiseFilterEnabled === active.noiseFilterEnabled
        ) continue;
        await stopSpeakerSession(active);
        sessions.delete(sessionKey);
      }
      await Promise.all([...activePublications]
        .filter(([sessionKey, current]) =>
          !sessions.has(sessionKey) &&
          !(current.member.noiseFilterEnabled &&
            failedNoiseFilterSessions.get(sessionKey) === current.publication)
        )
        .map(async ([sessionKey, current]) => {
        let active: Awaited<ReturnType<typeof startSpeakerSession>>;
        try {
          active = await startSpeakerSession(
            roomId,
            current.member.livekitIdentity,
            current.audioSource,
            current.member.sourceLanguage,
            current.member.noiseFilterEnabled,
            ctx.room,
            reportFailure(roomId, current.member.livekitIdentity)
          );
        } catch (error) {
          if (!(error instanceof NoiseFilterUnavailableError)) throw error;
          failedNoiseFilterSessions.set(sessionKey, current.publication);
          console.error(JSON.stringify({
            event: "noise_filter_initialization_failed",
            roomId
          }));
          await publishSpeechError(
            roomId, current.member.livekitIdentity, undefined, "NOISE_FILTER_UNAVAILABLE"
          );
          return;
        }
        if (
          active &&
          ctx.room.remoteParticipants.has(current.member.livekitIdentity) &&
          getAudioPublication(ctx.room, current.member.livekitIdentity, current.audioSource) === active.publication
        ) sessions.set(sessionKey, active);
        else if (active) await stopSpeakerSession(active);
      }));
    } catch (error) {
      console.error(JSON.stringify({
        event: "realtime_agent_reconcile_failed",
        roomId,
        error: error instanceof Error ? error.name : "unknown"
      }));
    } finally {
      reconciling = false;
    }
  };

  control.on("message", () => void reconcile());
  const timer = setInterval(() => void reconcile(), 2000);
  ctx.room.on(RoomEvent.ParticipantConnected, () => void reconcile());
  ctx.room.on(RoomEvent.ParticipantDisconnected, () => void reconcile());
  ctx.room.on(RoomEvent.TrackPublished, () => void reconcile());
  ctx.room.on(RoomEvent.TrackSubscribed, () => void reconcile());
  ctx.room.on(RoomEvent.TrackUnpublished, () => void reconcile());
  await reconcile();
  await new Promise<void>((resolve) => ctx.room.once(RoomEvent.Disconnected, () => resolve()));
  clearInterval(timer);
  await control.unsubscribe(controlChannel);
  await control.quit();
  await Promise.all([...sessions.values()].map(stopSpeakerSession));
}

export default defineAgent({ entry: runAgent });

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  cli.runApp(new ServerOptions({ agent: fileURLToPath(import.meta.url), agentName }));
}
