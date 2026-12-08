import {
  AgentSessionEventTypes,
  AgentSession,
  AutoSubscribe,
  ServerOptions,
  cli,
  defineAgent,
  voice,
  type JobContext
} from "@livekit/agents";
import * as google from "@livekit/agents-plugin-google";
import {
  RoomEvent,
  TrackSource,
  type RemoteTrackPublication,
  type Room
} from "@livekit/rtc-node";
import { Redis } from "ioredis";
import {
  createSpeechSilenceDebouncer,
  createSpeechTranscriptBuffer,
  getGeminiSttLanguage,
  type SpeechTranslationEvent,
  type SpeechTranscriptEvent
} from "./speech-chat.js";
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
  sourceLanguage: string | null;
  targetLanguage: string;
};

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

function getMicrophonePublication(room: Room, identity: string): RemoteTrackPublication | undefined {
  const participant = room.remoteParticipants.get(identity);
  return [...(participant?.trackPublications.values() || [])]
    .find((track) => track.source === TrackSource.SOURCE_MICROPHONE);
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
  event: SpeechTranscriptEvent
): Promise<void> {
  const state = await getRoomState(roomId);
  const speaker = state.members.find(member => member.livekitIdentity === livekitIdentity && member.sttConsent);
  if (!state.active || !speaker) return;
  await redis.publish(`room:${roomId}:events`, JSON.stringify({ ...event, speakerId: speaker.userId }));
}

async function publishSpeechTranslation(
  roomId: string,
  livekitIdentity: string,
  utteranceId: string,
  sourceText: string
): Promise<void> {
  const state = await getRoomState(roomId);
  const speaker = state.members.find(member => member.livekitIdentity === livekitIdentity && member.sttConsent);
  if (!state.active || !speaker) return;
  const event: SpeechTranslationEvent = {
    type: "speech-translation",
    speakerId: speaker.userId,
    utteranceId,
    sourceText,
    createdAt: new Date().toISOString()
  };
  await redis.publish(`room:${roomId}:events`, JSON.stringify(event));
}

async function sendSpeechMessage(
  roomId: string,
  livekitIdentity: string,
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
      body: JSON.stringify({ livekitIdentity, utteranceId, text })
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
  sourceLanguage: string | null,
  room: Room,
  onTranscriptFailure: (error: unknown, utteranceId?: string) => void
): Promise<{
  session: AgentSession;
  publication: RemoteTrackPublication;
  silenceDebouncer: ReturnType<typeof createSpeechSilenceDebouncer>;
  sourceLanguage: string | null;
} | null> {
  const publication = getMicrophonePublication(room, livekitIdentity);
  if (!publication) return null;
  publication.setSubscribed(true);
  const session = new AgentSession({
    stt: new google.beta.GeminiSTT({
      apiKey: process.env.GEMINI_API_KEY,
      model: sttModel,
      language: getGeminiSttLanguage(sourceLanguage)
    })
  });
  const transcriptBuffer = createSpeechTranscriptBuffer(livekitIdentity);
  let transcriptPublishQueue = Promise.resolve();
  const silenceDebouncer = createSpeechSilenceDebouncer(() => {
    const finalized = transcriptBuffer.finalize();
    if (!finalized) return;
    void transcriptPublishQueue
      .then(async () => {
        await publishSpeechTranslation(roomId, livekitIdentity, finalized.utteranceId, finalized.sourceText);
        await sendSpeechMessage(roomId, livekitIdentity, finalized.utteranceId, finalized.sourceText);
      })
      .catch((error: unknown) => onTranscriptFailure(error, finalized.utteranceId));
  });
  session.on(AgentSessionEventTypes.UserInputTranscribed, (event) => {
    const transcript = event.transcript.trim();
    if (!transcript) return;
    const transcriptEvent = transcriptBuffer.update(event.itemId, transcript, event.isFinal);
    const publish = transcriptPublishQueue.then(() =>
      publishSpeechTranscript(roomId, livekitIdentity, transcriptEvent)
    );
    transcriptPublishQueue = publish.catch((error: unknown) =>
      onTranscriptFailure(error, transcriptEvent.utteranceId)
    );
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
    return { session, publication, silenceDebouncer, sourceLanguage };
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
  }>();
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
      const activeMembers = state.active
        ? state.members.filter(member =>
            member.sttConsent && ctx.room.remoteParticipants.has(member.livekitIdentity)
          )
        : [];
      const activePublications = new Map(
        activeMembers.flatMap((member) => {
          const publication = getMicrophonePublication(ctx.room, member.livekitIdentity);
          return publication
            ? [[member.livekitIdentity, { publication, sourceLanguage: member.sourceLanguage }] as const]
            : [];
        })
      );
      for (const [identity, active] of sessions) {
        const current = activePublications.get(identity);
        if (
          current?.publication === active.publication &&
          current.sourceLanguage === active.sourceLanguage
        ) continue;
        await stopSpeakerSession(active);
        sessions.delete(identity);
      }
      await Promise.all([...activePublications].filter(([identity]) => !sessions.has(identity)).map(async ([identity, current]) => {
        const active = await startSpeakerSession(
          roomId,
          identity,
          current.sourceLanguage,
          ctx.room,
          reportFailure(roomId, identity)
        );
        if (
          active &&
          ctx.room.remoteParticipants.has(identity) &&
          getMicrophonePublication(ctx.room, identity) === active.publication
        ) sessions.set(identity, active);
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
