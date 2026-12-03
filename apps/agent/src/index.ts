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
import { Modality } from "@google/genai";
import {
  RoomEvent,
  TrackSource,
  type RemoteTrackPublication,
  type Room
} from "@livekit/rtc-node";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { getTranslationProvider, ProviderError } from "@trans-meet/translation-provider";
import { translateCaption } from "./captions.js";
import { fileURLToPath } from "node:url";

const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
  maxRetriesPerRequest: null,
  enableReadyCheck: false
});
const agentName = process.env.LIVEKIT_AGENT_NAME || "transmeet-captions";
const realtimeModel = process.env.GEMINI_STT_MODEL || "gemini-2.5-flash-native-audio-preview-12-2025";

function getMicrophonePublication(room: Room, identity: string): RemoteTrackPublication | undefined {
  const participant = room.remoteParticipants.get(identity);
  return [...(participant?.trackPublications.values() || [])]
    .find((track) => track.source === TrackSource.SOURCE_MICROPHONE);
}

async function publishCaptionError(roomId: string, code: string): Promise<void> {
  try {
    await redis.publish(`room:${roomId}:events`, JSON.stringify({ type: "caption-error", code }));
  } catch (error) {
    console.error(JSON.stringify({
      event: "caption_error_publish_failed",
      roomId,
      error: error instanceof Error ? error.name : "unknown"
    }));
  }
}

async function translateAndPublish(roomId: string, livekitIdentity: string, transcript: string): Promise<void> {
  const speaker = await prisma.roomMember.findFirst({
    where: {
      roomId,
      livekitIdentity,
      status: "approved",
      leftAt: null,
      sttConsent: true,
      room: { realtimeEnabled: true, closedAt: null, expiresAt: { gt: new Date() } }
    },
    select: { userId: true, sourceLanguage: true }
  });
  if (!speaker || !transcript.trim()) return;
  const recipients = await prisma.roomMember.findMany({
    where: { roomId, status: "approved", leftAt: null, receiveCaptions: true },
    select: { sourceLanguage: true, targetLanguage: true }
  });
  const events = await translateCaption({
    speakerId: speaker.userId,
    text: transcript,
    sourceLanguage: speaker.sourceLanguage || undefined,
    targetLanguages: recipients.map((recipient) => recipient.sourceLanguage || recipient.targetLanguage)
  }, getTranslationProvider());
  for (const event of events) {
    const speakerStillConsenting = await prisma.roomMember.count({
      where: {
        roomId,
        livekitIdentity,
        status: "approved",
        leftAt: null,
        sttConsent: true,
        room: { realtimeEnabled: true, closedAt: null, expiresAt: { gt: new Date() } }
      }
    });
    if (!speakerStillConsenting) return;
    const stillReceiving = await prisma.roomMember.count({
      where: {
        roomId,
        status: "approved",
        leftAt: null,
        receiveCaptions: true,
        OR: [
          { sourceLanguage: event.targetLanguage },
          { sourceLanguage: null, targetLanguage: event.targetLanguage }
        ]
      }
    });
    if (stillReceiving) {
      await redis.publish(`room:${roomId}:events`, JSON.stringify(event));
    }
  }
}

async function startSpeakerSession(
  roomId: string,
  livekitIdentity: string,
  room: Room,
  onTranscriptFailure: (error: unknown) => void
): Promise<{ session: AgentSession; publication: RemoteTrackPublication } | null> {
  const publication = getMicrophonePublication(room, livekitIdentity);
  if (!publication) return null;
  publication.setSubscribed(true);
  const session = new AgentSession({
    llm: new google.realtime.RealtimeModel({
      apiKey: process.env.GEMINI_API_KEY,
      model: realtimeModel,
      modalities: [Modality.TEXT],
      inputAudioTranscription: {},
      instructions: "Transcribe incoming speech. Do not speak or publish a reply."
    })
  });
  session.on(AgentSessionEventTypes.UserInputTranscribed, (event) => {
    if (!event.isFinal || !event.transcript.trim()) return;
    void translateAndPublish(roomId, livekitIdentity, event.transcript).catch(onTranscriptFailure);
  });
  session.on(AgentSessionEventTypes.Error, () => {
    console.error(JSON.stringify({ event: "realtime_session_error", roomId }));
    void publishCaptionError(roomId, "PROVIDER_UNAVAILABLE");
  });
  try {
    await session.start({
      agent: voice.Agent.create({ instructions: "Transcribe only; do not generate a spoken response." }),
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
    return { session, publication };
  } catch (error) {
    publication.setSubscribed(false);
    await session.close();
    throw error;
  }
}

async function stopSpeakerSession(active: { session: AgentSession; publication: RemoteTrackPublication }): Promise<void> {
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
  const sessions = new Map<string, { session: AgentSession; publication: RemoteTrackPublication }>();
  let reconciling = false;
  const reportFailure = (roomId: string) => (error: unknown) => {
    const code = error instanceof ProviderError ? error.code : "PROVIDER_UNAVAILABLE";
    console.error(JSON.stringify({
      event: "caption_translation_failed",
      roomId,
      error: code
    }));
    void publishCaptionError(roomId, code);
  };
  const reconcile = async () => {
    if (reconciling) return;
    reconciling = true;
    try {
      const room = await prisma.room.findUnique({
        where: { id: roomId },
        include: {
          members: {
            where: { status: "approved", leftAt: null, sttConsent: true },
            select: { livekitIdentity: true }
          }
        }
      });
      const activeIdentities = new Set(
        room?.realtimeEnabled && !room.closedAt
          ? room.members
              .map((member) => member.livekitIdentity)
              .filter((identity) => ctx.room.remoteParticipants.has(identity))
          : []
      );
      const activePublications = new Map(
        [...activeIdentities].flatMap((identity) => {
          const publication = getMicrophonePublication(ctx.room, identity);
          return publication ? [[identity, publication] as const] : [];
        })
      );
      for (const [identity, active] of sessions) {
        if (activePublications.get(identity) === active.publication) continue;
        await stopSpeakerSession(active);
        sessions.delete(identity);
      }
      await Promise.all([...activePublications.keys()].filter((identity) => !sessions.has(identity)).map(async (identity) => {
        const active = await startSpeakerSession(
          roomId,
          identity,
          ctx.room,
          reportFailure(roomId)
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
