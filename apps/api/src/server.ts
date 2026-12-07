import Fastify, { type FastifyError, type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import multipart from "@fastify/multipart";
import websocket from "@fastify/websocket";
import { Prisma, PrismaClient, type Session, type User } from "@prisma/client";
import argon2 from "argon2";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  GetObjectCommand,
  S3Client
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { AccessToken, AgentDispatchClient, RoomServiceClient, ServerError } from "livekit-server-sdk";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import nodemailer from "nodemailer";
import { passwordResetEmail, verificationEmail } from "./mail-template.js";
import { MAX_TRANSLATION_CHARS, supportedSourceLanguages } from "@trans-meet/shared";
import { getTranslationProvider, ProviderError, translateWithProtections } from "@trans-meet/translation-provider";
import { getRoomChatTranslationPlan, translateRoomChatMessage } from "./room-chat.js";

const MAX_ROOM_CHAT_CHARS = 2000;
const supportedLanguageCodes = new Set<string>(
  supportedSourceLanguages.filter((language) => language.code !== "auto").map((language) => language.code)
);
function defaultTargetLanguage(sourceLanguage: string): string {
  return sourceLanguage === "vi" ? "ja" : "vi";
}

declare module "fastify" {
  interface FastifyRequest {
    authSession: (Session & { user: User }) | null;
  }
}

const app = Fastify({
  logger: {
    redact: ["req.headers.cookie", "req.headers.authorization", "req.body.email", "req.body.password", "req.body.text", "req.body.token", "req.body.inviteToken"]
  },
  bodyLimit: 30 * 1024 * 1024,
  genReqId: () => randomUUID()
});
const prisma = new PrismaClient();
const codespaceName = process.env.CODESPACE_NAME || "";
const codespaceDomain = process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN || "";
const validCodespace = /^[a-z0-9-]+$/i.test(codespaceName) && /^[a-z0-9.-]+$/i.test(codespaceDomain);
const codespaceOrigins = validCodespace
  ? [`https://${codespaceName}-3000.${codespaceDomain}`]
  : [];
const appOrigin = codespaceOrigins[0] || new URL(process.env.APP_BASE_URL || "http://localhost:3000").origin;
const allowedOrigins = new Set(codespaceOrigins.length
  ? codespaceOrigins
  : [new URL(process.env.APP_BASE_URL || "http://localhost:3000").origin]);
function isAllowedBrowserOrigin(
  origin: string | undefined,
  referer: string | undefined,
  fetchSite: string | undefined
): boolean {
  if (origin && allowedOrigins.has(origin)) return true;
  if (!validCodespace || origin !== "http://localhost:3000") return false;
  if (fetchSite === "same-origin") return true;
  if (!referer) return false;
  try {
    return new URL(referer).origin === codespaceOrigins[0];
  } catch {
    return false;
  }
}
const cookieName = process.env.NODE_ENV === "production" ? "__Host-transmeet" : "transmeet";
const secureCookie = process.env.COOKIE_SECURE === "true" || appOrigin.startsWith("https://");
if (process.env.NODE_ENV === "production") {
  const requiredProductionConfig = [
    "APP_BASE_URL",
    "DATABASE_URL",
    "REDIS_URL",
    "MINIO_ENDPOINT",
    "MINIO_PUBLIC_ENDPOINT",
    "MINIO_ACCESS_KEY",
    "MINIO_SECRET_KEY",
    "LIVEKIT_INTERNAL_URL",
    "LIVEKIT_URL",
    "LIVEKIT_API_KEY",
    "LIVEKIT_API_SECRET",
    "SMTP_HOST",
    "INTERNAL_API_TOKEN"
  ];
  const missing = requiredProductionConfig.filter((key) => !process.env[key]?.trim());
  const placeholders = ["local-only", "localhost", "devkey", "secret"];
  const weakValues = requiredProductionConfig.filter((key) =>
    placeholders.some((placeholder) => process.env[key]?.toLowerCase().includes(placeholder))
  );
  const securePublicUrls =
    process.env.MINIO_PUBLIC_ENDPOINT?.startsWith("https://") &&
    process.env.LIVEKIT_URL?.startsWith("wss://");
  if (missing.length || weakValues.length || !secureCookie || !appOrigin.startsWith("https://") || !securePublicUrls) {
    throw new Error(
      `Invalid production configuration. Missing: ${missing.join(", ") || "none"}; unsafe: ${weakValues.join(", ") || "none"}; COOKIE_SECURE and HTTPS APP_BASE_URL are required.`
    );
  }
}
getTranslationProvider();
const redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
  maxRetriesPerRequest: null,
  enableReadyCheck: false
});
const documentQueue = new Queue("documents", { connection: redis });
function createS3Client(endpoint: string): S3Client {
  return new S3Client({
    region: "us-east-1",
    endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.MINIO_ACCESS_KEY || "local-minio-access",
      secretAccessKey: process.env.MINIO_SECRET_KEY || "local-only-minio-secret"
    }
  });
}
const s3 = createS3Client(process.env.MINIO_ENDPOINT || "http://localhost:9000");
const s3Public = createS3Client(process.env.MINIO_PUBLIC_ENDPOINT || "http://localhost:9000");
const bucket = process.env.MINIO_BUCKET || "trans-meet";
const livekitService = new RoomServiceClient(
  process.env.LIVEKIT_INTERNAL_URL || "http://localhost:7880",
  process.env.LIVEKIT_API_KEY || "devkey",
  process.env.LIVEKIT_API_SECRET || "secret"
);
const livekitAgentDispatch = new AgentDispatchClient(
  process.env.LIVEKIT_INTERNAL_URL || "http://localhost:7880",
  process.env.LIVEKIT_API_KEY || "devkey",
  process.env.LIVEKIT_API_SECRET || "secret"
);
const livekitAgentName = process.env.LIVEKIT_AGENT_NAME || "transmeet-captions";

async function disconnectLiveKitIdentity(roomId: string, identity: string): Promise<void> {
  const participants = await livekitService.listParticipants(roomId);
  if (!participants.some((participant) => participant.identity === identity)) return;
  await livekitService.removeParticipant(roomId, identity);
}

async function deleteLiveKitAgentDispatch(dispatchId: string, roomName: string): Promise<void> {
  try {
    await livekitAgentDispatch.deleteDispatch(dispatchId, roomName);
  } catch (error) {
    if (error instanceof ServerError && error.status === 404) return;
    throw error;
  }
}

async function disconnectUserFromRooms(userId: string): Promise<void> {
  const memberships = await prisma.roomMember.findMany({
    where: { userId, leftAt: null },
    select: { roomId: true, livekitIdentity: true }
  });
  await Promise.all(memberships.map((member) => disconnectLiveKitIdentity(member.roomId, member.livekitIdentity)));
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

type RoomWebSocketTicket = { roomId: string; userId: string; sessionId: string };
const roomWebSocketTickets = new WeakMap<FastifyRequest, RoomWebSocketTicket>();

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

async function consumeRoomWebSocketTicket(request: FastifyRequest): Promise<RoomWebSocketTicket | null> {
  const route = /^\/api\/v1\/rooms\/([^/?]+)\/events(?:\?.*)?$/.exec(request.url);
  const protocols = request.headers["sec-websocket-protocol"];
  if (!route || typeof protocols !== "string") return null;
  const ticketProtocol = protocols.split(",").map((protocol) => protocol.trim())
    .find((protocol) => protocol.startsWith("trans-meet-ticket."));
  const ticket = ticketProtocol?.slice("trans-meet-ticket.".length);
  if (!ticket || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) return null;
  const value = await redis.getdel(`room:ws-ticket:${hash(ticket)}`);
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as { roomId?: unknown; userId?: unknown; sessionId?: unknown };
    if (
      parsed.roomId === route[1] &&
      typeof parsed.userId === "string" &&
      typeof parsed.sessionId === "string"
    ) return { roomId: route[1], userId: parsed.userId, sessionId: parsed.sessionId };
  } catch {
    return null;
  }
  return null;
}

async function recordAudit(action: string, actorId?: string, resourceId?: string): Promise<void> {
  await prisma.auditEvent.create({
    data: {
      action,
      ...(actorId ? { actorId } : {}),
      ...(resourceId ? { resourceId } : {})
    }
  });
}

function setSessionCookie(reply: FastifyReply, token: string, expiresAt: Date): void {
  reply.setCookie(cookieName, token, {
    httpOnly: true,
    secure: secureCookie,
    sameSite: "lax",
    path: "/",
    expires: expiresAt
  });
}

function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(cookieName, { path: "/", sameSite: "lax", secure: secureCookie });
}

function secureEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function fail(reply: FastifyReply, statusCode: number, code: string, message: string): void {
  reply.code(statusCode).send({
    error: { code, message, requestId: reply.request.id }
  });
}

async function createSession(userId: string, reply: FastifyReply): Promise<{ csrfToken: string }> {
  const token = randomToken();
  const csrfToken = randomToken();
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);
  await prisma.session.create({
    data: {
      userId,
      tokenHash: hash(token),
      csrfHash: hash(csrfToken),
      idleExpires: new Date(Date.now() + 2 * 60 * 60 * 1000),
      expiresAt
    }
  });
  setSessionCookie(reply, token, expiresAt);
  return { csrfToken };
}

async function getSession(request: FastifyRequest) {
  const token = request.cookies[cookieName];
  if (!token) return null;
  const session = await prisma.session.findUnique({
    where: { tokenHash: hash(token) },
    include: { user: true }
  });
  if (!session || session.revokedAt || session.expiresAt <= new Date() || session.idleExpires <= new Date()) {
    return null;
  }
  await prisma.session.update({
    where: { id: session.id },
    data: {
      lastSeenAt: new Date(),
      idleExpires: new Date(Math.min(Date.now() + 2 * 60 * 60 * 1000, session.expiresAt.getTime()))
    }
  });
  return session;
}

async function requireUser(request: FastifyRequest, reply: FastifyReply): Promise<User | null> {
  request.authSession = await getSession(request);
  if (!request.authSession) {
    fail(reply, 401, "UNAUTHORIZED", "Please sign in.");
    return null;
  }
  return request.authSession.user;
}

async function requireVerifiedUser(request: FastifyRequest, reply: FastifyReply): Promise<User | null> {
  const user = await requireUser(request, reply);
  if (user && !user.emailVerified) {
    fail(reply, 403, "FORBIDDEN", "Verify your email address before using this feature.");
    return null;
  }
  return user;
}

app.decorateRequest("authSession", null);

await app.register(cookie);
await app.register(cors, {
  origin: (origin, callback) => callback(null, origin !== undefined && allowedOrigins.has(origin)),
  credentials: true,
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"]
});
await app.register(rateLimit, {
  global: true,
  max: 120,
  timeWindow: "1 minute",
  keyGenerator: (request) => `${request.ip}:${request.routeOptions.url || request.url.split("?")[0]}`,
  redis
});
await app.register(multipart, {
  limits: { fileSize: 20 * 1024 * 1024, files: 1 }
});
await app.register(websocket);

app.addHook("onRequest", async (request, reply) => {
  if (request.url.startsWith("/health/")) return;
  const origin = request.headers.origin;
  let refererOrigin: string | undefined;
  try {
    refererOrigin = request.headers.referer ? new URL(request.headers.referer).origin : undefined;
  } catch {
    refererOrigin = undefined;
  }
  const originAllowed = origin
    ? isAllowedBrowserOrigin(
        origin,
        request.headers.referer,
        typeof request.headers["sec-fetch-site"] === "string" ? request.headers["sec-fetch-site"] : undefined
      )
    : Boolean(refererOrigin && allowedOrigins.has(refererOrigin));
  const roomSocketTicket = request.method === "GET"
    ? await consumeRoomWebSocketTicket(request)
    : null;
  if (roomSocketTicket) roomWebSocketTickets.set(request, roomSocketTicket);
  const ticketAllowsCodespacesSocket = Boolean(
    validCodespace &&
    origin === "http://localhost:3000" &&
    roomSocketTicket
  );
  const allowedRequestOrigin = originAllowed || ticketAllowsCodespacesSocket;
  const safeMethod = ["GET", "HEAD", "OPTIONS"].includes(request.method);
  if ((!safeMethod && !allowedRequestOrigin) || (origin && !allowedRequestOrigin)) {
    request.log.warn({
      origin,
      refererOrigin,
      secFetchSite: request.headers["sec-fetch-site"],
      allowedOrigins: [...allowedOrigins]
    }, "Blocked request with disallowed origin");
    fail(reply, 403, "FORBIDDEN", "Origin is not allowed.");
    return reply;
  }
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
  const session = await getSession(request);
  request.authSession = session;
  if (!session) return;
  const csrf = request.headers["x-csrf-token"];
  if (typeof csrf !== "string" || !secureEqual(session.csrfHash, hash(csrf))) {
    fail(reply, 403, "FORBIDDEN", "CSRF token is missing or invalid.");
    return reply;
  }
});

app.setErrorHandler((error: FastifyError, request, reply) => {
  request.log.error({ err: error, requestId: request.id }, "request failed");
  if (error.statusCode === 413) {
    return fail(reply, 413, "INVALID_INPUT", "Request exceeds the allowed size.");
  }
  if (error.statusCode === 429) {
    return fail(reply, 429, "RATE_LIMITED", "Too many requests.");
  }
  return fail(reply, 500, "INTERNAL", "An unexpected error occurred.");
});

app.get("/health/live", async () => ({ status: "ok" }));
app.get("/health/ready", async (_request, reply) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    await redis.ping();
    return { status: "ok" };
  } catch {
    return reply.code(503).send({ status: "not_ready" });
  }
});

app.get<{ Params: { id: string } }>(
  "/api/v1/internal/agent/rooms/:id",
  { config: { rateLimit: { max: 600, timeWindow: "1 minute" } } },
  async (request, reply) => {
    const expectedToken = process.env.INTERNAL_API_TOKEN || "";
    const providedToken = request.headers["x-internal-token"];
    if (!expectedToken) return fail(reply, 503, "PROVIDER_NOT_CONFIGURED", "Internal agent access is not configured.");
    if (typeof providedToken !== "string" || !secureEqual(expectedToken, providedToken)) {
      return fail(reply, 401, "UNAUTHORIZED", "Internal authentication is required.");
    }
    const room = await prisma.room.findUnique({
      where: { id: request.params.id },
      select: {
        realtimeEnabled: true,
        closedAt: true,
        expiresAt: true,
        members: {
          where: { status: "approved", leftAt: null },
          select: {
            livekitIdentity: true,
            userId: true,
            sttConsent: true,
            receiveCaptions: true,
            sourceLanguage: true,
            targetLanguage: true
          }
        }
      }
    });
    if (!room) return { active: false, members: [] };
    return {
      active: room.realtimeEnabled && !room.closedAt && room.expiresAt > new Date(),
      members: room.members
    };
  }
);

app.get("/api/v1/auth/csrf", async (request, reply) => {
  const session = await getSession(request);
  if (!session) return fail(reply, 401, "UNAUTHORIZED", "Please sign in.");
  const token = randomToken();
  await prisma.session.update({ where: { id: session.id }, data: { csrfHash: hash(token) } });
  return { csrfToken: token };
});

const passwordOptions = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 1
};
const dummyPasswordHash = await argon2.hash(randomToken(), passwordOptions);

app.post<{ Body: { email?: string; password?: string } }>(
  "/api/v1/auth/register",
  { config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } },
  async (request, reply) => {
  const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
  const password = typeof request.body?.password === "string" ? request.body.password : "";
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12 || password.length > 128) {
    return fail(reply, 400, "INVALID_INPUT", "Provide a valid email and a password of 12-128 characters.");
  }
  const passwordHash = await argon2.hash(password, passwordOptions);
  let user: User;
  try {
    user = await prisma.user.create({ data: { email, passwordHash } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return reply.code(202).send({ message: "If registration is available, a verification email has been sent." });
    }
    throw error;
  }
  await recordAudit("auth.register", user.id, user.id);
  const rawToken = randomToken();
  await prisma.authToken.create({
    data: {
      userId: user.id,
      tokenHash: hash(rawToken),
      kind: "verify-email",
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
    }
  });
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || "localhost",
    port: Number(process.env.SMTP_PORT || 1025),
    secure: false,
    ...(process.env.SMTP_USER ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } } : {})
  });
  const verificationUrl = `${appOrigin}/verify-email#token=${encodeURIComponent(rawToken)}`;
  await transporter.sendMail({
    from: "Trans Meet <noreply@trans-meet.local>",
    to: email,
    subject: "Xác minh tài khoản Trans Meet",
    text: `Mở ${verificationUrl} để xác minh tài khoản. Liên kết có hiệu lực trong 24 giờ.`,
    html: verificationEmail(verificationUrl)
  });
  return reply.code(202).send({ message: "If registration is available, a verification email has been sent." });
});

app.post<{ Body: { email?: string; password?: string } }>(
  "/api/v1/auth/login",
  { config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } },
  async (request, reply) => {
  const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
  const password = typeof request.body?.password === "string" ? request.body.password : "";
  const user = await prisma.user.findUnique({ where: { email } });
  const valid = await argon2.verify(user?.passwordHash || dummyPasswordHash, password);
  if (!user || !valid) {
    await recordAudit("auth.login_failed", user?.id);
    return fail(reply, 401, "UNAUTHORIZED", "Invalid email or password.");
  }
  const { csrfToken } = await createSession(user.id, reply);
  await recordAudit("auth.login", user.id);
  return {
    user: {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      preferredLanguage: user.preferredLanguage
    },
    csrfToken
  };
});

app.get("/api/v1/auth/me", async (request, reply) => {
  const user = await requireUser(request, reply);
  return user
    ? {
      user: {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        preferredLanguage: user.preferredLanguage
      }
    }
    : undefined;
});

app.patch<{ Body: { preferredLanguage?: string } }>("/api/v1/auth/preferences", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const preferredLanguage = request.body?.preferredLanguage;
  if (typeof preferredLanguage !== "string" || !supportedLanguageCodes.has(preferredLanguage)) {
    return fail(reply, 400, "INVALID_INPUT", "Choose a supported default language.");
  }
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { preferredLanguage }
  });
  await recordAudit("user.language_preference_updated", user.id);
  return { preferredLanguage: updated.preferredLanguage };
});

app.get("/api/v1/auth/sessions", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const sessions = await prisma.session.findMany({
    where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, createdAt: true, lastSeenAt: true, expiresAt: true }
  });
  return {
    sessions: sessions.map((session) => ({
      ...session,
      isCurrent: session.id === request.authSession?.id
    }))
  };
});

app.delete<{ Params: { id: string } }>("/api/v1/auth/sessions/:id", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const result = await prisma.session.updateMany({
    where: { id: request.params.id, userId: user.id, revokedAt: null },
    data: { revokedAt: new Date() }
  });
  if (!result.count) return fail(reply, 404, "NOT_FOUND", "Session not found.");
  await recordAudit("auth.session_revoked", user.id, request.params.id);
  await disconnectUserFromRooms(user.id);
  return { ok: true };
});

app.post("/api/v1/auth/logout", async (request, reply) => {
  const session = request.authSession || await getSession(request);
  if (session) {
    await prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    await recordAudit("auth.logout", session.userId, session.id);
    await disconnectUserFromRooms(session.userId);
  }
  clearSessionCookie(reply);
  return { ok: true };
});

app.post<{ Body: { token?: string } }>(
  "/api/v1/auth/verify-email",
  { config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } },
  async (request, reply) => {
  const token = request.body?.token;
  if (!token) return fail(reply, 400, "INVALID_INPUT", "Verification token is required.");
  const record = await prisma.authToken.findFirst({
    where: { tokenHash: hash(token), kind: "verify-email", usedAt: null, expiresAt: { gt: new Date() } }
  });
  if (!record) return fail(reply, 400, "INVALID_INPUT", "Verification token is invalid or expired.");
  await prisma.$transaction([
    prisma.authToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
    prisma.user.update({ where: { id: record.userId }, data: { emailVerified: true } })
  ]);
  await recordAudit("auth.email_verified", record.userId, record.userId);
  return { ok: true };
});

app.post<{ Body: { email?: string } }>(
  "/api/v1/auth/forgot-password",
  { config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } },
  async (request, reply) => {
  const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
  const user = await prisma.user.findUnique({ where: { email } });
  if (user) {
    const rawToken = randomToken();
    await prisma.authToken.create({
      data: {
        userId: user.id,
        tokenHash: hash(rawToken),
        kind: "reset-password",
        expiresAt: new Date(Date.now() + 30 * 60 * 1000)
      }
    });
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST || "localhost",
      port: Number(process.env.SMTP_PORT || 1025),
      secure: false,
      ...(process.env.SMTP_USER ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } } : {})
    });
    const resetUrl = `${appOrigin}/reset-password#token=${encodeURIComponent(rawToken)}`;
    await transporter.sendMail({
      from: "Trans Meet <noreply@trans-meet.local>",
      to: email,
      subject: "Đặt lại mật khẩu Trans Meet",
      text: `Mở ${resetUrl} để đặt lại mật khẩu. Liên kết có hiệu lực trong 30 phút.`,
      html: passwordResetEmail(resetUrl)
    });
  }
  return reply.send({ message: "If the account exists, recovery instructions have been sent." });
});

app.post<{ Body: { token?: string; password?: string } }>(
  "/api/v1/auth/reset-password",
  { config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } },
  async (request, reply) => {
  const token = typeof request.body?.token === "string" ? request.body.token : "";
  const password = typeof request.body?.password === "string" ? request.body.password : "";
  if (password.length < 12 || password.length > 128) {
    return fail(reply, 400, "INVALID_INPUT", "Password must contain 12-128 characters.");
  }
  const record = await prisma.authToken.findFirst({
    where: { tokenHash: hash(token), kind: "reset-password", usedAt: null, expiresAt: { gt: new Date() } }
  });
  if (!record) return fail(reply, 400, "INVALID_INPUT", "Reset token is invalid or expired.");
  await prisma.$transaction([
    prisma.authToken.updateMany({
      where: { userId: record.userId, kind: "reset-password", usedAt: null },
      data: { usedAt: new Date() }
    }),
    prisma.user.update({ where: { id: record.userId }, data: { passwordHash: await argon2.hash(password, passwordOptions) } }),
    prisma.session.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: new Date() } })
  ]);
  await recordAudit("auth.password_reset", record.userId, record.userId);
  await disconnectUserFromRooms(record.userId);
  return { ok: true };
});

app.delete<{ Body: { password?: string } }>(
  "/api/v1/auth/account",
  { config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } },
  async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const password = typeof request.body?.password === "string" ? request.body.password : "";
  const authenticatedUser = request.authSession?.user;
  if (!password || !authenticatedUser || !(await argon2.verify(authenticatedUser.passwordHash, password))) {
    return fail(reply, 403, "FORBIDDEN", "The password is incorrect.");
  }
  const jobs = await prisma.documentJob.findMany({ where: { userId: user.id } });
  const rooms = await prisma.room.findMany({
    where: { hostId: user.id, closedAt: null },
    select: { id: true, realtimeDispatchId: true }
  });
  const roomIds = rooms.map((room) => room.id);
  const memberships = await prisma.roomMember.findMany({
    where: {
      leftAt: null,
      OR: [{ userId: user.id }, { roomId: { in: roomIds } }]
    },
    select: { roomId: true, livekitIdentity: true }
  });
  await prisma.$transaction([
    prisma.documentJob.updateMany({
      where: { userId: user.id, deletedAt: null },
      data: { deletedAt: new Date(), status: "DELETED" }
    }),
    prisma.room.updateMany({
      where: { hostId: user.id, closedAt: null },
      data: {
        closedAt: new Date(),
        locked: true,
        realtimeEnabled: false,
        realtimeDispatchId: null,
        authVersion: { increment: 1 }
      }
    }),
    prisma.roomInvite.updateMany({
      where: { roomId: { in: roomIds }, revokedAt: null },
      data: { revokedAt: new Date() }
    }),
    prisma.roomMember.updateMany({
      where: {
        leftAt: null,
        OR: [{ userId: user.id }, { roomId: { in: roomIds } }]
      },
      data: { status: "left", leftAt: new Date(), sttConsent: false }
    })
  ]);
  await Promise.all(memberships.map((member) =>
    disconnectLiveKitIdentity(member.roomId, member.livekitIdentity)
  ));
  await Promise.all(rooms.flatMap((room) => room.realtimeDispatchId
    ? [deleteLiveKitAgentDispatch(room.realtimeDispatchId, room.id)]
    : []
  ));
  for (const job of jobs) {
    await documentQueue.remove(job.id).catch((error: unknown) => {
      app.log.warn({ jobId: job.id, error: error instanceof Error ? error.message : "unknown" }, "Document queue removal deferred after deletion");
    });
    for (const key of [job.incomingKey, job.snapshotKey, job.resultKey]) {
      if (key) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    }
  }
  await prisma.$transaction([
    prisma.auditEvent.create({
      data: { actorId: user.id, action: "auth.account_deleted", resourceId: user.id }
    }),
    prisma.deletionTombstone.create({ data: { subject: hash(user.id) } }),
    prisma.user.delete({ where: { id: user.id } })
  ]);
  clearSessionCookie(reply);
  return { ok: true };
});

app.get("/api/v1/translations/capabilities", async (_request, reply) => {
  try {
    const provider = getTranslationProvider();
    const capabilities = provider.getCapabilities();
    return {
      provider: process.env.TRANSLATION_PROVIDER || "gemini",
      sourceLanguages: capabilities.sourceLanguages,
      targetLanguages: capabilities.targetLanguages,
      autoDetect: capabilities.supportsAutoDetect,
      maxInputCharacters: capabilities.maxInputCharacters
    };
  } catch (error) {
    if (error instanceof ProviderError) {
      return fail(reply, 503, error.code, error.message);
    }
    throw error;
  }
});

app.post<{
  Body: { text?: string; sourceLanguage?: string; targetLanguage?: string; saveHistory?: boolean };
}>("/api/v1/translations", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (request, reply) => {
  const user = await requireVerifiedUser(request, reply);
  if (!user) return;
  const { text, sourceLanguage, targetLanguage, saveHistory = false } = request.body || {};
  if (
    typeof text !== "string" ||
    !text.trim() ||
    text.length > MAX_TRANSLATION_CHARS ||
    typeof targetLanguage !== "string" ||
    !supportedLanguageCodes.has(targetLanguage) ||
    (sourceLanguage !== undefined &&
      (typeof sourceLanguage !== "string" ||
        (sourceLanguage !== "auto" && !supportedLanguageCodes.has(sourceLanguage)))) ||
    typeof saveHistory !== "boolean"
  ) {
    return fail(reply, 400, "INVALID_INPUT", `Text is required and must be at most ${MAX_TRANSLATION_CHARS} characters; target language is required.`);
  }
  try {
    const result = await translateWithProtections(getTranslationProvider(), {
      text,
      sourceLanguage: sourceLanguage && sourceLanguage !== "auto" ? sourceLanguage : undefined,
      targetLanguage
    });
    if (saveHistory) {
      const saved = await prisma.translationRecord.create({
        data: {
          userId: user.id,
          sourceLanguage: result.detectedSourceLanguage || sourceLanguage,
          targetLanguage,
          sourceText: text,
          translatedText: result.translatedText,
          provider: result.provider,
          model: result.model
        }
      });
      await recordAudit("translation.saved", user.id, saved.id);
    }
    return { ...result, sourceLanguage: result.detectedSourceLanguage || sourceLanguage, targetLanguage };
  } catch (error) {
    if (error instanceof ProviderError) {
      return fail(reply, error.code === "PROVIDER_NOT_CONFIGURED" ? 503 : 502, error.code, error.message);
    }
    throw error;
  }
});

app.get("/api/v1/translations", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  return {
    translations: await prisma.translationRecord.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 100
    })
  };
});

app.delete<{ Params: { id: string } }>("/api/v1/translations/:id", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const result = await prisma.translationRecord.deleteMany({ where: { id: request.params.id, userId: user.id } });
  if (!result.count) return fail(reply, 404, "NOT_FOUND", "Translation not found.");
  await recordAudit("translation.deleted", user.id, request.params.id);
  return { ok: true };
});

app.post<{ Body: { filename?: string; targetLanguage?: string; sourceLanguage?: string } }>(
  "/api/v1/documents",
  { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
  async (request, reply) => {
  const user = await requireVerifiedUser(request, reply);
  if (!user) return;
  const filename = typeof request.body?.filename === "string" ? request.body.filename.trim() : "";
  const targetLanguage = request.body?.targetLanguage;
  const sourceLanguage = request.body?.sourceLanguage;
  if (
    !filename ||
    filename.length > 255 ||
    typeof targetLanguage !== "string" ||
    !supportedLanguageCodes.has(targetLanguage) ||
    (sourceLanguage !== undefined &&
      (typeof sourceLanguage !== "string" ||
        (sourceLanguage !== "auto" && !supportedLanguageCodes.has(sourceLanguage)))) ||
    !/\.(docx|pdf|xlsx)$/i.test(filename)
  ) {
    return fail(reply, 400, "INVALID_INPUT", "Upload a PDF, DOCX, or XLSX file and choose a target language.");
  }
  const mimeType = /\.pdf$/i.test(filename)
    ? "application/pdf"
    : /\.xlsx$/i.test(filename)
      ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const id = randomUUID();
  const incomingKey = `incoming/${user.id}/${id}`;
  const job = await prisma.documentJob.create({
    data: {
      id,
      userId: user.id,
      filename,
      incomingKey,
      status: "PENDING_UPLOAD",
      targetLanguage,
      sourceLanguage: sourceLanguage === "auto" ? null : sourceLanguage,
      mimeType,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
    }
  });
  await recordAudit("document.created", user.id, job.id);
  const upload = await createPresignedPost(s3Public, {
    Bucket: bucket,
    Key: incomingKey,
    Fields: { "Content-Type": mimeType },
    Conditions: [
      ["content-length-range", 1, 20 * 1024 * 1024],
      ["eq", "$Content-Type", mimeType]
    ],
    Expires: 300
  });
  return reply.code(201).send({ id: job.id, status: job.status, uploadUrl: upload.url, uploadFields: upload.fields, objectKey: incomingKey, maxBytes: 20 * 1024 * 1024 });
});

app.post<{ Params: { id: string } }>(
  "/api/v1/documents/:id/complete-upload",
  { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
  async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const job = await prisma.documentJob.findFirst({
    where: { id: request.params.id, userId: user.id, deletedAt: null }
  });
  if (!job || !job.incomingKey) return fail(reply, 404, "NOT_FOUND", "Document job not found.");
  let snapshotKey: string | null = null;
  try {
    const claimed = await prisma.documentJob.updateMany({
      where: { id: job.id, userId: user.id, status: "PENDING_UPLOAD", deletedAt: null },
      data: { status: "FINALIZING" }
    });
    if (!claimed.count) return fail(reply, 409, "CONFLICT", "Upload was already finalized.");
    const stat = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: job.incomingKey }));
    const size = stat.ContentLength || 0;
    if (size > 20 * 1024 * 1024 || size <= 0 || stat.ContentType !== job.mimeType) {
      await prisma.documentJob.update({ where: { id: job.id }, data: { status: "FAILED", errorCode: "FILE_VALIDATION_FAILED" } });
      return fail(reply, 400, "INVALID_INPUT", "File size or MIME type is outside allowed limits.");
    }
    snapshotKey = `private/${user.id}/${job.id}/source`;
    await s3.send(new CopyObjectCommand({ Bucket: bucket, Key: snapshotKey, CopySource: `${bucket}/${job.incomingKey}` }));
    await prisma.documentJob.update({
      where: { id: job.id },
      data: { snapshotKey, sizeBytes: size, status: "QUEUED" }
    });
    await documentQueue.add("translate-document", { jobId: job.id }, { jobId: job.id, attempts: 2, backoff: { type: "exponential", delay: 5000 } });
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: job.incomingKey })).catch((error: unknown) => {
      request.log.warn({ jobId: job.id, error: error instanceof Error ? error.message : "unknown" }, "Temporary upload cleanup deferred");
    });
    return reply.code(202).send({ id: job.id, status: "QUEUED" });
  } catch (error) {
    request.log.error({ jobId: job.id, error: error instanceof Error ? error.message : "unknown" }, "Document upload finalization failed");
    await prisma.documentJob.updateMany({
      where: { id: job.id, status: { in: ["FINALIZING", "QUEUED"] }, deletedAt: null },
      data: { status: "FAILED", errorCode: "UPLOAD_VERIFY_FAILED" }
    });
    if (snapshotKey) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: snapshotKey })).catch((cleanupError: unknown) => {
        request.log.warn({ jobId: job.id, error: cleanupError instanceof Error ? cleanupError.message : "unknown" }, "Failed upload snapshot cleanup deferred");
      });
    }
    return fail(reply, 502, "UPLOAD_FINALIZATION_FAILED", "Uploaded file could not be queued for processing.");
  }
});

app.get<{ Params: { id: string } }>("/api/v1/documents/:id", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const job = await prisma.documentJob.findFirst({
    where: { id: request.params.id, userId: user.id, deletedAt: null },
    select: { id: true, filename: true, status: true, progress: true, errorCode: true, createdAt: true, targetLanguage: true }
  });
  if (!job) return fail(reply, 404, "NOT_FOUND", "Document job not found.");
  return job;
});

app.get<{ Params: { id: string } }>("/api/v1/documents/:id/result", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const job = await prisma.documentJob.findFirst({
    where: { id: request.params.id, userId: user.id, status: "COMPLETED", deletedAt: null }
  });
  if (!job?.resultKey) return fail(reply, 404, "NOT_FOUND", "Completed document result not found.");
  return {
    downloadUrl: await getSignedUrl(s3Public, new GetObjectCommand({
      Bucket: bucket,
      Key: job.resultKey,
      ResponseContentDisposition: `attachment; filename="translated-${job.id}.${job.mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ? "xlsx" : "docx"}"`,
      ResponseContentType: job.mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        ? job.mimeType
        : "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    }), { expiresIn: 120 }),
    expiresIn: 120
  };
});

app.delete<{ Params: { id: string } }>("/api/v1/documents/:id", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const job = await prisma.documentJob.findFirst({ where: { id: request.params.id, userId: user.id } });
  if (!job) return fail(reply, 404, "NOT_FOUND", "Document job not found.");
  await prisma.documentJob.update({ where: { id: job.id }, data: { deletedAt: new Date(), status: "DELETED" } });
  await recordAudit("document.deleted", user.id, job.id);
  await documentQueue.remove(job.id).catch((error: unknown) => {
    app.log.warn({ jobId: job.id, error: error instanceof Error ? error.message : "unknown" }, "Document queue removal deferred after deletion");
  });
  for (const key of [job.incomingKey, job.snapshotKey, job.resultKey]) {
    if (key) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }
  return { ok: true };
});

app.post<{ Body: { name?: string; password?: string; lobbyEnabled?: boolean } }>(
  "/api/v1/rooms",
  { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
  async (request, reply) => {
  const user = await requireVerifiedUser(request, reply);
  if (!user) return;
  const name = typeof request.body?.name === "string" ? request.body.name.trim().slice(0, 100) || "Meeting" : "Meeting";
  const password = request.body?.password;
  if (password !== undefined && (typeof password !== "string" || password.length < 10 || password.length > 128)) {
    return fail(reply, 400, "INVALID_INPUT", "Room password must contain 10-128 characters.");
  }
  const code = randomBytes(8).toString("base64url");
  const room = await prisma.room.create({
    data: {
      code,
      name,
      hostId: user.id,
      passwordHash: password ? await argon2.hash(password, passwordOptions) : null,
      lobbyEnabled: request.body?.lobbyEnabled ?? true,
      expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000),
      members: {
        create: {
          userId: user.id,
          role: "host",
          status: "approved",
          sourceLanguage: user.preferredLanguage,
          targetLanguage: user.preferredLanguage ? defaultTargetLanguage(user.preferredLanguage) : "en",
          languagePreferencesSet: Boolean(user.preferredLanguage),
          livekitIdentity: `${user.id}:${randomUUID()}`
        }
      }
    }
  });
  await recordAudit("room.created", user.id, room.id);
  return reply.code(201).send({ id: room.id, code: room.code, name: room.name });
});

app.get("/api/v1/rooms", async (request, reply) => {
  const user = await requireVerifiedUser(request, reply);
  if (!user) return;
  const rooms = await prisma.room.findMany({
    where: {
      OR: [
        { hostId: user.id },
        {
          members: {
            some: {
              userId: user.id,
              OR: [
                { status: "approved", leftAt: null },
                { status: "left", leftAt: { not: null } }
              ]
            }
          }
        }
      ]
    },
    orderBy: { createdAt: "desc" },
    include: {
      members: {
        where: { userId: user.id },
        select: { role: true, status: true },
        take: 1
      },
      chatMessages: {
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
        take: 1
      }
    }
  });
  return {
    rooms: rooms.map((room) => ({
      id: room.id,
      code: room.code,
      name: room.name,
      role: room.members[0]?.role || "host",
      status: room.members[0]?.status || "left",
      locked: room.locked,
      closedAt: room.closedAt?.toISOString() || null,
      expiresAt: room.expiresAt.toISOString(),
      createdAt: room.createdAt.toISOString(),
      lastMessageAt: room.chatMessages[0]?.createdAt.toISOString() || null
    }))
  };
});

app.patch<{ Params: { id: string }; Body: { name?: string } }>("/api/v1/rooms/:id", async (request, reply) => {
  const user = await requireVerifiedUser(request, reply);
  if (!user) return;
  const name = typeof request.body?.name === "string" ? request.body.name.trim() : "";
  if (!name || name.length > 100) {
    return fail(reply, 400, "INVALID_INPUT", "Room name must contain 1-100 characters.");
  }
  const updated = await prisma.room.updateMany({
    where: { id: request.params.id, hostId: user.id },
    data: { name }
  });
  if (!updated.count) return fail(reply, 404, "NOT_FOUND", "Room not found.");
  await recordAudit("room.renamed", user.id, request.params.id);
  return { id: request.params.id, name };
});

app.post<{ Body: { code?: string; password?: string; inviteToken?: string } }>(
  "/api/v1/rooms/join",
  { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
  async (request, reply) => {
  const user = await requireVerifiedUser(request, reply);
  if (!user) return;
  const code = typeof request.body?.code === "string" ? request.body.code : "";
  const inviteToken = typeof request.body?.inviteToken === "string" ? request.body.inviteToken : "";
  const invite = inviteToken
    ? await prisma.roomInvite.findFirst({
      where: { tokenHash: hash(inviteToken), revokedAt: null, expiresAt: { gt: new Date() } },
      include: { room: true }
    })
    : null;
  const room = code ? await prisma.room.findUnique({ where: { code } }) : invite?.room;
  if (inviteToken && (!invite || (code && invite.roomId !== room?.id))) {
    return fail(reply, 404, "NOT_FOUND", "Invitation is invalid or expired.");
  }
  if (!room || room.closedAt || room.locked || room.expiresAt <= new Date()) return fail(reply, 404, "NOT_FOUND", "Room is unavailable.");
  if (room.passwordHash && !(await argon2.verify(room.passwordHash, typeof request.body?.password === "string" ? request.body.password : ""))) {
    return fail(reply, 403, "FORBIDDEN", "Room password is incorrect.");
  }
  const existing = await prisma.roomMember.findUnique({
    where: { roomId_userId: { roomId: room.id, userId: user.id } }
  });
  if (existing?.status === "kicked") return fail(reply, 403, "FORBIDDEN", "You can no longer join this room.");
  const status = room.lobbyEnabled ? "pending" : "approved";
  const livekitIdentity = existing?.leftAt ? `${user.id}:${randomUUID()}` : undefined;
  const member = await prisma.roomMember.upsert({
    where: { roomId_userId: { roomId: room.id, userId: user.id } },
    update: { status, leftAt: null, ...(livekitIdentity ? { livekitIdentity } : {}) },
    create: {
      roomId: room.id,
      userId: user.id,
      role: "participant",
      status,
      sourceLanguage: user.preferredLanguage,
      targetLanguage: user.preferredLanguage ? defaultTargetLanguage(user.preferredLanguage) : "en",
      languagePreferencesSet: Boolean(user.preferredLanguage),
      livekitIdentity: `${user.id}:${randomUUID()}`
    }
  });
  await recordAudit("room.join_requested", user.id, room.id);
  return reply.code(202).send({ roomId: room.id, status: member.status, message: status === "pending" ? "Waiting for host approval." : "Ready to join." });
});

app.post<{ Params: { id: string } }>("/api/v1/rooms/:id/rejoin", async (request, reply) => {
  const user = await requireVerifiedUser(request, reply);
  if (!user) return;
  const now = new Date();
  const room = await prisma.room.findFirst({
    where: { id: request.params.id, closedAt: null, locked: false, expiresAt: { gt: now } }
  });
  if (!room) return fail(reply, 409, "CONFLICT", "This room is no longer available to rejoin.");
  const membership = await prisma.roomMember.findFirst({
    where: {
      roomId: room.id,
      userId: user.id,
      role: { not: "host" },
      status: "left",
      leftAt: { not: null }
    }
  });
  if (!membership) return fail(reply, 403, "FORBIDDEN", "You cannot rejoin this room.");
  const status = room.lobbyEnabled ? "pending" : "approved";
  const updated = await prisma.roomMember.updateMany({
    where: {
      id: membership.id,
      status: "left",
      leftAt: { not: null },
      room: { closedAt: null, locked: false, expiresAt: { gt: now } }
    },
    data: {
      status,
      leftAt: null,
      joinedAt: now,
      sttConsent: false,
      livekitIdentity: `${user.id}:${randomUUID()}`
    }
  });
  if (!updated.count) return fail(reply, 409, "CONFLICT", "Room membership changed. Refresh the room list.");
  await recordAudit("room.rejoin_requested", user.id, room.id);
  await redis.publish(`room:${room.id}:events`, JSON.stringify({ type: "lobby-updated" }));
  return { roomId: room.id, status, message: status === "pending" ? "Waiting for host approval." : "Ready to rejoin." };
});

app.get<{ Params: { id: string } }>("/api/v1/rooms/:id/membership", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const member = await prisma.roomMember.findFirst({
    where: { roomId: request.params.id, userId: user.id },
    select: { status: true, leftAt: true, room: { select: { closedAt: true, locked: true } } }
  });
  if (!member || member.room.closedAt) return fail(reply, 404, "NOT_FOUND", "Room membership is no longer active.");
  return { status: member.status, locked: member.room.locked };
});

app.post<{ Params: { id: string }; Body: { userId?: string; action?: "approve" | "reject" } }>("/api/v1/rooms/:id/approve", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const userId = request.body?.userId;
  const action = request.body?.action;
  if (typeof userId !== "string" || (action !== "approve" && action !== "reject")) {
    return fail(reply, 400, "INVALID_INPUT", "A member and approve/reject action are required.");
  }
  const room = await prisma.room.findFirst({
    where: { id: request.params.id, hostId: user.id, closedAt: null }
  });
  if (!room) return fail(reply, 404, "NOT_FOUND", "Room not found.");
  if (room.locked && action === "approve") {
    return fail(reply, 409, "CONFLICT", "Unlock the room before approving new participants.");
  }
  const where = {
    roomId: room.id,
    status: "pending",
    leftAt: null,
    userId
  };
  const result = await prisma.roomMember.updateMany({
    where,
    data: action === "reject"
      ? { status: "rejected", leftAt: new Date() }
      : { status: "approved" }
  });
  await recordAudit(action === "reject" ? "room.member_rejected" : "room.member_approved", user.id, userId);
  await redis.publish(`room:${room.id}:events`, JSON.stringify({ type: "lobby-updated" }));
  return { approved: action === "reject" ? 0 : result.count, rejected: action === "reject" ? result.count : 0 };
});

app.get<{ Params: { id: string } }>("/api/v1/rooms/:id/pending", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const room = await prisma.room.findFirst({ where: { id: request.params.id, hostId: user.id, closedAt: null } });
  if (!room) return fail(reply, 404, "NOT_FOUND", "Room not found.");
  return {
    members: await prisma.roomMember.findMany({
      where: { roomId: room.id, status: "pending", leftAt: null },
      select: { id: true, userId: true, joinedAt: true }
    })
  };
});

app.post<{ Params: { id: string }; Body: { locked?: boolean } }>("/api/v1/rooms/:id/lock", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const locked = request.body?.locked !== false;
  const membersToDisconnect = await prisma.$transaction(async (transaction) => {
    const updated = await transaction.room.updateMany({
      where: { id: request.params.id, hostId: user.id, closedAt: null },
      data: { locked, authVersion: { increment: 1 } }
    });
    if (!updated.count) return null;
    if (!locked) return [];
    const members = await transaction.roomMember.findMany({
      where: {
        roomId: request.params.id,
        role: { not: "host" },
        status: "approved",
        leftAt: null
      },
      select: { id: true, livekitIdentity: true }
    });
    await transaction.roomMember.updateMany({
      where: {
        roomId: request.params.id,
        role: { not: "host" },
        status: "approved",
        leftAt: null
      },
      data: { status: "left", leftAt: new Date(), sttConsent: false }
    });
    return members;
  });
  if (!membersToDisconnect) return fail(reply, 404, "NOT_FOUND", "Room not found.");
  await recordAudit(locked ? "room.locked" : "room.unlocked", user.id, request.params.id);
  await Promise.all(membersToDisconnect.map((member) =>
    disconnectLiveKitIdentity(request.params.id, member.livekitIdentity)
  ));
  await redis.publish(`room:${request.params.id}:events`, JSON.stringify({ type: locked ? "room-locked" : "room-unlocked" }));
  await redis.publish(`room:${request.params.id}:control`, JSON.stringify({ type: "membership-changed" }));
  return { ok: true, locked };
});

app.post<{ Params: { id: string } }>(
  "/api/v1/rooms/:id/rotate-invite",
  { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
  async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const room = await prisma.room.findFirst({
    where: { id: request.params.id, hostId: user.id, closedAt: null, expiresAt: { gt: new Date() } }
  });
  if (!room) return fail(reply, 404, "NOT_FOUND", "Room not found.");
  const token = randomToken();
  await prisma.$transaction([
    prisma.roomInvite.updateMany({
      where: { roomId: room.id, revokedAt: null },
      data: { revokedAt: new Date() }
    }),
    prisma.roomInvite.create({
      data: { roomId: room.id, tokenHash: hash(token), expiresAt: room.expiresAt }
    })
  ]);
  await recordAudit("room.invite_rotated", user.id, room.id);
  return { token, expiresAt: room.expiresAt };
});

app.post<{ Params: { id: string } }>("/api/v1/rooms/:id/leave", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const member = await prisma.roomMember.findFirst({
    where: { roomId: request.params.id, userId: user.id, leftAt: null }
  });
  if (!member) return fail(reply, 404, "NOT_FOUND", "Room membership not found.");
  if (member.role === "host") return fail(reply, 409, "CONFLICT", "The host must end the room instead of leaving it.");
  const leftAt = new Date();
  await prisma.roomMember.update({
    where: { id: member.id },
    data: { leftAt, status: member.status === "pending" ? "rejected" : "left", sttConsent: false }
  });
  await recordAudit(member.status === "pending" ? "room.member_rejected" : "room.member_left", user.id, request.params.id);
  await disconnectLiveKitIdentity(request.params.id, member.livekitIdentity);
  await redis.publish(`room:${request.params.id}:events`, JSON.stringify({ type: "member-left", userId: user.id }));
  return { ok: true };
});

app.post<{ Params: { id: string }; Body: { userId?: string } }>("/api/v1/rooms/:id/kick", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const room = await prisma.room.findFirst({ where: { id: request.params.id, hostId: user.id, closedAt: null } });
  if (!room || typeof request.body?.userId !== "string") return fail(reply, 404, "NOT_FOUND", "Room member not found.");
  const member = await prisma.roomMember.findFirst({
    where: { roomId: room.id, userId: request.body.userId, role: { not: "host" }, leftAt: null }
  });
  if (!member) return fail(reply, 404, "NOT_FOUND", "Room member not found.");
  await prisma.roomMember.update({ where: { id: member.id }, data: { status: "kicked", leftAt: new Date(), sttConsent: false } });
  await recordAudit("room.member_kicked", user.id, member.id);
  await disconnectLiveKitIdentity(room.id, member.livekitIdentity);
  await redis.publish(`room:${room.id}:events`, JSON.stringify({ type: "member-removed", userId: member.userId }));
  return { ok: true };
});

app.post<{ Params: { id: string } }>("/api/v1/rooms/:id/close", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const room = await prisma.room.findFirst({ where: { id: request.params.id, hostId: user.id, closedAt: null } });
  if (!room) return fail(reply, 404, "NOT_FOUND", "Room not found.");
  await prisma.room.update({
    where: { id: room.id },
    data: {
      closedAt: new Date(),
      realtimeEnabled: false,
      realtimeDispatchId: null,
      authVersion: { increment: 1 }
    }
  });
  await recordAudit("room.closed", user.id, room.id);
  await prisma.roomInvite.updateMany({ where: { roomId: room.id, revokedAt: null }, data: { revokedAt: new Date() } });
  const members = await prisma.roomMember.findMany({ where: { roomId: room.id, leftAt: null } });
  await prisma.roomMember.updateMany({
    where: { roomId: room.id, leftAt: null, status: "pending" },
    data: { status: "rejected", leftAt: new Date(), sttConsent: false }
  });
  await prisma.roomMember.updateMany({
    where: { roomId: room.id, leftAt: null, status: "approved" },
    data: { status: "left", leftAt: new Date(), sttConsent: false }
  });
  await Promise.all([
    ...members.map((member) => disconnectLiveKitIdentity(room.id, member.livekitIdentity)),
    ...(room.realtimeDispatchId
      ? [deleteLiveKitAgentDispatch(room.realtimeDispatchId, room.id)]
      : [])
  ]);
  await redis.publish(`room:${room.id}:events`, JSON.stringify({ type: "room-closed" }));
  await redis.publish(`room:${room.id}:control`, JSON.stringify({ type: "room-closed" }));
  return { ok: true };
});

app.patch<{ Params: { id: string }; Body: { enabled?: boolean } }>(
  "/api/v1/rooms/:id/realtime",
  { config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } },
  async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    if (typeof request.body?.enabled !== "boolean") {
      return fail(reply, 400, "INVALID_INPUT", "An enabled value is required.");
    }
    const room = await prisma.room.findFirst({
      where: { id: request.params.id, hostId: user.id, closedAt: null, expiresAt: { gt: new Date() } }
    });
    if (!room) return fail(reply, 404, "NOT_FOUND", "Room not found.");
    if (!request.body.enabled) {
      const updated = await prisma.room.updateMany({
        where: { id: room.id, hostId: user.id, closedAt: null },
        data: { realtimeEnabled: false, realtimeDispatchId: null, authVersion: { increment: 1 } }
      });
      if (!updated.count) return fail(reply, 404, "NOT_FOUND", "Room not found.");
      await recordAudit("room.realtime_disabled", user.id, room.id);
      await redis.publish(`room:${room.id}:events`, JSON.stringify({ type: "realtime-disabled" }));
      await redis.publish(`room:${room.id}:control`, JSON.stringify({ type: "realtime-disabled" }));
      if (room.realtimeDispatchId) {
        await deleteLiveKitAgentDispatch(room.realtimeDispatchId, room.id);
      }
      return { enabled: false };
    }
    if (!process.env.GEMINI_API_KEY) {
      return fail(reply, 503, "PROVIDER_NOT_CONFIGURED", "Gemini must be configured for realtime speech processing.");
    }
    if (room.realtimeEnabled) return { enabled: true };
    const consentingMembers = await prisma.roomMember.count({
      where: { roomId: room.id, status: "approved", leftAt: null, sttConsent: true }
    });
    if (!consentingMembers) {
      return fail(reply, 409, "CONFLICT", "At least one active member must consent before enabling realtime processing.");
    }
    const claimed = await prisma.room.updateMany({
      where: { id: room.id, hostId: user.id, closedAt: null, realtimeEnabled: false },
      data: { realtimeEnabled: true, authVersion: { increment: 1 } }
    });
    if (!claimed.count) return fail(reply, 409, "CONFLICT", "Realtime settings changed; refresh the room and try again.");
    let dispatchId: string;
    try {
      const dispatch = await livekitAgentDispatch.createDispatch(room.id, livekitAgentName, {
        metadata: JSON.stringify({ roomId: room.id })
      });
      dispatchId = dispatch.id;
    } catch (error) {
      await prisma.room.updateMany({
        where: { id: room.id, realtimeEnabled: true, realtimeDispatchId: null },
        data: { realtimeEnabled: false }
      });
      request.log.error(
        { roomId: room.id, error: error instanceof Error ? error.name : "unknown" },
        "Realtime agent dispatch failed"
      );
      return fail(reply, 503, "PROVIDER_UNAVAILABLE", "Realtime captions could not be started.");
    }
    let stored: { count: number };
    try {
      stored = await prisma.room.updateMany({
        where: { id: room.id, hostId: user.id, closedAt: null, realtimeEnabled: true, realtimeDispatchId: null },
        data: { realtimeDispatchId: dispatchId }
      });
    } catch (error) {
      await deleteLiveKitAgentDispatch(dispatchId, room.id).catch((cleanupError: unknown) => {
        request.log.warn({
          roomId: room.id,
          error: cleanupError instanceof Error ? cleanupError.name : "unknown"
        }, "Orphaned realtime dispatch cleanup failed");
      });
      await prisma.room.updateMany({
        where: { id: room.id, realtimeEnabled: true, realtimeDispatchId: null },
        data: { realtimeEnabled: false }
      });
      throw error;
    }
    if (!stored.count) {
      await deleteLiveKitAgentDispatch(dispatchId, room.id);
      return fail(reply, 409, "CONFLICT", "Realtime settings changed; refresh the room and try again.");
    }
    await recordAudit("room.realtime_enabled", user.id, room.id);
    await redis.publish(`room:${room.id}:events`, JSON.stringify({ type: "realtime-enabled" }));
    await redis.publish(`room:${room.id}:control`, JSON.stringify({ type: "realtime-enabled" }));
    return { enabled: true };
  }
);

app.patch<{ Params: { id: string }; Body: { sttConsent?: boolean; receiveCaptions?: boolean; sourceLanguage?: string | null; targetLanguage?: string } }>("/api/v1/rooms/:id/preferences", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const body = request.body || {};
  if (
    (body.sttConsent !== undefined && typeof body.sttConsent !== "boolean") ||
    (body.receiveCaptions !== undefined && typeof body.receiveCaptions !== "boolean") ||
    (body.sourceLanguage !== undefined &&
      body.sourceLanguage !== null &&
      typeof body.sourceLanguage !== "string") ||
    (body.targetLanguage !== undefined && typeof body.targetLanguage !== "string") ||
    (body.sourceLanguage !== undefined &&
      body.sourceLanguage !== null &&
      body.sourceLanguage !== "auto" &&
      !supportedLanguageCodes.has(body.sourceLanguage)) ||
    (body.targetLanguage !== undefined && !supportedLanguageCodes.has(body.targetLanguage))
  ) {
    return fail(reply, 400, "INVALID_INPUT", "Room preferences are invalid.");
  }
  const member = await prisma.roomMember.findFirst({
    where: { roomId: request.params.id, userId: user.id, status: "approved", leftAt: null }
  });
  if (!member) return fail(reply, 403, "FORBIDDEN", "You are not an active room member.");
  const updated = await prisma.roomMember.update({
    where: { id: member.id },
    data: {
      ...(typeof body.sttConsent === "boolean" ? { sttConsent: body.sttConsent } : {}),
      ...(typeof body.receiveCaptions === "boolean" ? { receiveCaptions: body.receiveCaptions } : {}),
      ...(body.sourceLanguage !== undefined
        ? { sourceLanguage: body.sourceLanguage === "auto" ? null : body.sourceLanguage }
        : {}),
      ...(body.targetLanguage ? { targetLanguage: body.targetLanguage } : {}),
      ...(body.sourceLanguage !== undefined || body.targetLanguage !== undefined
        ? { languagePreferencesSet: true }
        : {})
    }
  });
  await recordAudit("room.preferences_updated", user.id, member.id);
  await redis.publish(`room:${request.params.id}:events`, JSON.stringify({ type: "member-preferences-updated" }));
  await redis.publish(`room:${request.params.id}:control`, JSON.stringify({ type: "member-preferences-updated" }));
  return { sttConsent: updated.sttConsent, receiveCaptions: updated.receiveCaptions, sourceLanguage: updated.sourceLanguage, targetLanguage: updated.targetLanguage };
});

app.post<{
  Params: { id: string };
  Body: { text?: string; sourceLanguage?: string };
}>(
  "/api/v1/rooms/:id/chat",
  { config: { rateLimit: { max: 12, timeWindow: "1 minute" } } },
  async (request, reply) => {
    const user = await requireVerifiedUser(request, reply);
    if (!user) return;
    const { text, sourceLanguage } = request.body || {};
    if (
      typeof text !== "string" ||
      !text.trim() ||
      text.length > MAX_ROOM_CHAT_CHARS ||
      (sourceLanguage !== undefined &&
        (typeof sourceLanguage !== "string" ||
          (sourceLanguage !== "auto" && !supportedLanguageCodes.has(sourceLanguage))))
    ) {
      return fail(reply, 400, "INVALID_INPUT", `Message is required and must be at most ${MAX_ROOM_CHAT_CHARS} characters.`);
    }

    const roomId = request.params.id;
    const member = await prisma.roomMember.findFirst({
      where: {
        roomId,
        userId: user.id,
        status: "approved",
        leftAt: null,
        room: { closedAt: null, expiresAt: { gt: new Date() } }
      }
    });
    if (!member) return fail(reply, 403, "FORBIDDEN", "You are not an active room member.");

    const recipients = await prisma.roomMember.findMany({
      where: {
        roomId,
        userId: { not: user.id },
        status: "approved",
        leftAt: null,
        room: { closedAt: null, expiresAt: { gt: new Date() } }
      },
      select: { userId: true, sourceLanguage: true, targetLanguage: true }
    });
    const messageId = randomUUID();
    const effectiveSourceLanguage = sourceLanguage && sourceLanguage !== "auto"
      ? sourceLanguage
      : member.sourceLanguage || undefined;
    const translationPlan = getRoomChatTranslationPlan(member, recipients);
    const createdAt = new Date();
    await prisma.roomChatMessage.create({
      data: {
        id: messageId,
        roomId,
        senderId: user.id,
        sourceText: text.trim(),
        sourceLanguage: effectiveSourceLanguage,
        createdAt
      }
    });
    try {
      const translations = await translateRoomChatMessage({
        messageId,
        senderId: user.id,
        text: text.trim(),
        sourceLanguage: effectiveSourceLanguage,
        targetLanguages: [
          ...translationPlan.recipientTargets.map((recipient) => recipient.targetLanguage),
          translationPlan.senderTargetLanguage
        ]
      }, getTranslationProvider());
      const translationsByLanguage = new Map(translations.map((translation) => [
        translation.targetLanguage,
        translation
      ]));
      const currentMembers = await prisma.roomMember.findMany({
        where: {
          roomId,
          status: "approved",
          leftAt: null,
          room: { closedAt: null, expiresAt: { gt: new Date() } }
        },
        select: { userId: true, sourceLanguage: true, targetLanguage: true }
      });
      if (!currentMembers.some((current) => current.userId === user.id)) {
        await prisma.roomChatMessage.updateMany({
          where: { id: messageId, status: "PENDING" },
          data: { status: "FAILED" }
        });
        return fail(reply, 403, "FORBIDDEN", "You are no longer an active room member.");
      }
      const currentMembersById = new Map(currentMembers.map((current) => [current.userId, current]));
      const persistedTranslations: Array<{
        messageId: string;
        recipientId: string;
        targetLanguage: string;
        translatedText: string;
      }> = [];
      const eventsToPublish: string[] = [];
      for (const { recipientId, targetLanguage } of translationPlan.recipientTargets) {
        const currentRecipient = currentMembersById.get(recipientId);
        const currentTargetLanguage = currentRecipient?.sourceLanguage || currentRecipient?.targetLanguage;
        const translation = translationsByLanguage.get(targetLanguage);
        if (!currentRecipient || currentTargetLanguage !== targetLanguage || !translation) continue;
        persistedTranslations.push({
          messageId,
          recipientId,
          targetLanguage,
          translatedText: translation.translatedText
        });
        eventsToPublish.push(JSON.stringify({ ...translation, recipientId, createdAt: createdAt.toISOString() }));
      }
      const senderTranslation = translationsByLanguage.get(translationPlan.senderTargetLanguage);
      if (!senderTranslation) throw new Error("Sender translation is missing.");
      persistedTranslations.push({
        messageId,
        recipientId: user.id,
        targetLanguage: senderTranslation.targetLanguage,
        translatedText: senderTranslation.translatedText
      });
      await prisma.$transaction([
        prisma.roomChatTranslation.createMany({ data: persistedTranslations }),
        prisma.roomChatMessage.update({
          where: { id: messageId },
          data: {
            status: "COMPLETED",
            sourceLanguage: senderTranslation.sourceLanguage || effectiveSourceLanguage
          }
        })
      ]);
      await Promise.all(eventsToPublish.map((event) => redis.publish(`room:${roomId}:events`, event)));
      return reply.code(202).send({
        messageId,
        sourceLanguage: senderTranslation.sourceLanguage || effectiveSourceLanguage,
        targetLanguage: senderTranslation.targetLanguage,
        translatedText: senderTranslation.translatedText,
        createdAt: createdAt.toISOString()
      });
    } catch (error) {
      await prisma.roomChatMessage.updateMany({
        where: { id: messageId, status: "PENDING" },
        data: { status: "FAILED" }
      });
      if (error instanceof ProviderError) {
        return fail(reply, error.code === "PROVIDER_NOT_CONFIGURED" ? 503 : 502, error.code, error.message);
      }
      throw error;
    }
  }
);

app.get<{ Params: { id: string }; Querystring: { before?: string } }>("/api/v1/rooms/:id/chat", async (request, reply) => {
  const user = await requireVerifiedUser(request, reply);
  if (!user) return;
  const member = await prisma.roomMember.findFirst({
    where: {
      roomId: request.params.id,
      userId: user.id,
      OR: [
        { status: "approved", leftAt: null },
        { status: "left", leftAt: { not: null } }
      ]
    }
  });
  if (!member) return fail(reply, 403, "FORBIDDEN", "You are not allowed to view this room history.");
  const before = request.query.before;
  if (before !== undefined && (
    typeof before !== "string" ||
    !await prisma.roomChatMessage.findFirst({ where: { id: before, roomId: member.roomId }, select: { id: true } })
  )) {
    return fail(reply, 400, "INVALID_INPUT", "Chat history cursor is invalid.");
  }
  const messages = await prisma.roomChatMessage.findMany({
    where: { roomId: member.roomId },
    include: { translations: { where: { recipientId: user.id } } },
    orderBy: { createdAt: "desc" },
    ...(before ? { cursor: { id: before }, skip: 1 } : {}),
    take: 101
  });
  const hasMore = messages.length > 100;
  const page = messages.slice(0, 100);
  return {
    hasMore,
    messages: page.reverse().map((chatMessage) => {
      const translation = chatMessage.translations[0];
      return {
        messageId: chatMessage.id,
        senderId: chatMessage.senderId || "",
        sourceText: chatMessage.sourceText,
        sourceLanguage: chatMessage.sourceLanguage || undefined,
        targetLanguage: translation?.targetLanguage,
        translatedText: translation?.translatedText,
        translationStatus: chatMessage.status === "PENDING"
          ? "pending"
          : chatMessage.status === "FAILED"
            ? "failed"
            : translation
              ? "complete"
              : "unavailable",
        createdAt: chatMessage.createdAt.toISOString()
      };
    })
  };
});

app.post<{ Params: { id: string } }>("/api/v1/rooms/:id/livekit-token", async (request, reply) => {
  const user = await requireUser(request, reply);
  if (!user) return;
  const member = await prisma.roomMember.findFirst({
    where: {
      roomId: request.params.id,
      userId: user.id,
      status: "approved",
      leftAt: null,
      room: {
        closedAt: null,
        expiresAt: { gt: new Date() },
        OR: [{ locked: false }, { hostId: user.id }]
      }
    },
    include: { room: true }
  });
  if (!member) return fail(reply, 403, "FORBIDDEN", "Room membership is not active.");
  const livekitKey = process.env.LIVEKIT_API_KEY;
  const livekitSecret = process.env.LIVEKIT_API_SECRET;
  if (!livekitKey || !livekitSecret) return fail(reply, 503, "PROVIDER_NOT_CONFIGURED", "LiveKit is not configured.");
  const token = new AccessToken(livekitKey, livekitSecret, {
    identity: member.livekitIdentity,
    ttl: "60s",
    metadata: JSON.stringify({ roomId: member.roomId, userId: user.id, role: member.role })
  });
  token.addGrant({
    roomJoin: true,
    room: member.roomId,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true
  });
  const livekitUrl = validCodespace
    ? `wss://${codespaceName}-7880.${codespaceDomain}`
    : process.env.LIVEKIT_URL || "ws://localhost:7880";
  return { token: await token.toJwt(), url: livekitUrl, expiresIn: 60 };
});

await app.register(async (instance) => {
  instance.post<{ Params: { id: string } }>("/api/v1/rooms/:id/events-ticket", async (request, reply) => {
    const user = await requireVerifiedUser(request, reply);
    if (!user) return;
    const session = request.authSession;
    if (!session) return fail(reply, 401, "UNAUTHORIZED", "Please sign in.");
    const member = await prisma.roomMember.findFirst({
      where: {
        roomId: request.params.id,
        userId: user.id,
        status: "approved",
        leftAt: null,
        room: { closedAt: null }
      }
    });
    if (!member) return fail(reply, 403, "FORBIDDEN", "Room membership is not active.");
    const ticket = randomToken();
    const stored = await redis.set(
      `room:ws-ticket:${hash(ticket)}`,
      JSON.stringify({ roomId: member.roomId, userId: user.id, sessionId: session.id }),
      "EX",
      60,
      "NX"
    );
    if (stored !== "OK") return fail(reply, 503, "UNAVAILABLE", "Could not create a room connection.");
    return { ticket, expiresIn: 60 };
  });

  instance.get("/api/v1/rooms/:id", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const params = request.params as { id: string };
    let member = await prisma.roomMember.findFirst({
      where: { roomId: params.id, userId: user.id, status: "approved", leftAt: null },
      include: { room: true, user: { select: { preferredLanguage: true } } }
    });
    if (!member) return fail(reply, 403, "FORBIDDEN", "You are not an active room member.");
    if (!member.languagePreferencesSet && member.user.preferredLanguage) {
      member = await prisma.roomMember.update({
        where: { id: member.id },
        data: {
          sourceLanguage: member.user.preferredLanguage,
          targetLanguage: defaultTargetLanguage(member.user.preferredLanguage),
          languagePreferencesSet: true
        },
        include: { room: true, user: { select: { preferredLanguage: true } } }
      });
    }
    return {
      id: member.room.id,
      code: member.room.code,
      name: member.room.name,
      locked: member.room.locked,
      realtimeEnabled: member.room.realtimeEnabled,
      realtimeAvailable: Boolean(process.env.GEMINI_API_KEY),
      role: member.role,
      sttConsent: member.sttConsent,
      receiveCaptions: member.receiveCaptions,
      sourceLanguage: member.sourceLanguage,
      targetLanguage: member.targetLanguage,
      languagePreferencesSet: member.languagePreferencesSet,
      preferredLanguage: member.user.preferredLanguage,
      members: await prisma.roomMember.findMany({
        where: { roomId: member.roomId, status: "approved", leftAt: null },
        select: {
          userId: true,
          role: true,
          sttConsent: true,
          receiveCaptions: true,
          targetLanguage: true
        }
      })
    };
  });

  instance.get<{ Params: { id: string } }>("/api/v1/rooms/:id/events", { websocket: true }, (socket, request) => {
    const roomId = request.params.id;
    const ticket = roomWebSocketTickets.get(request);
    let subscriber: Redis | null = null;
    let timer: NodeJS.Timeout | null = null;
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      if (timer) clearInterval(timer);
      if (subscriber) {
        await subscriber.unsubscribe(`room:${roomId}:events`);
        await subscriber.quit();
      }
      socket.close(1008, "Room access ended");
    };
    void (async () => {
      const originAllowed = isAllowedBrowserOrigin(
        request.headers.origin,
        request.headers.referer,
        typeof request.headers["sec-fetch-site"] === "string" ? request.headers["sec-fetch-site"] : undefined
      );
      const ticketAllowsCodespacesSocket = Boolean(
        ticket &&
        ticket.roomId === roomId &&
        validCodespace &&
        request.headers.origin === "http://localhost:3000"
      );
      if (!originAllowed && !ticketAllowsCodespacesSocket) return close();
      const session = ticket
        ? await prisma.session.findFirst({
            where: {
              id: ticket.sessionId,
              userId: ticket.userId,
              revokedAt: null,
              expiresAt: { gt: new Date() },
              idleExpires: { gt: new Date() }
            }
          })
        : await getSession(request);
      if (!session) return close();
      const member = await prisma.roomMember.findFirst({
        where: { roomId, userId: session.userId, status: "approved", leftAt: null, room: { closedAt: null } }
      });
      if (!member) return close();
      subscriber = redis.duplicate();
      subscriber.on("message", async (_channel, rawEvent) => {
        let event: { type?: string; targetLanguage?: string; recipientId?: string; userId?: string };
        try {
          event = JSON.parse(rawEvent) as typeof event;
        } catch {
          return;
        }
        const [currentSession, currentMember] = await Promise.all([
          prisma.session.findFirst({
            where: { id: session.id, revokedAt: null, expiresAt: { gt: new Date() }, idleExpires: { gt: new Date() } }
          }),
          prisma.roomMember.findFirst({
            where: { roomId, userId: session.userId, status: "approved", leftAt: null, room: { closedAt: null } }
          })
        ]);
        if (!currentSession) return close();
        if (
          event.type === "member-removed" &&
          event.userId === session.userId
        ) {
          if (socket.readyState === 1) socket.send(JSON.stringify({ type: "member-kicked" }));
          return close();
        }
        if (event.type === "room-closed") {
          if (socket.readyState === 1) socket.send(JSON.stringify({ type: "room-closed" }));
          return close();
        }
        if (!currentMember) return close();
        if (
          event.type === "caption" &&
          (!currentMember.receiveCaptions ||
            event.targetLanguage !== (currentMember.sourceLanguage || currentMember.targetLanguage))
        ) return;
        if (
          event.type === "chat-message" &&
          (event.recipientId !== session.userId ||
            event.targetLanguage !== (currentMember.sourceLanguage || currentMember.targetLanguage))
        ) return;
        if (socket.readyState === 1) socket.send(rawEvent);
      });
      await subscriber.subscribe(`room:${roomId}:events`);
      if (socket.readyState === 1) socket.send(JSON.stringify({ type: "room-ready" }));
      socket.on("message", (data: Buffer) => {
        if (data.toString() !== "ping") return void close();
        const now = new Date();
        void prisma.session.updateMany({
          where: {
            id: session.id,
            revokedAt: null,
            expiresAt: { gt: now },
            idleExpires: { gt: now }
          },
          data: {
            lastSeenAt: now,
            idleExpires: new Date(Math.min(Date.now() + 2 * 60 * 60 * 1000, session.expiresAt.getTime()))
          }
        }).then(({ count }) => {
          if (!count) return close();
          if (socket.readyState === 1) socket.send("pong");
        }).catch(() => void close());
      });
      timer = setInterval(() => {
        const now = new Date();
        void prisma.session.findFirst({
          where: {
            id: session.id,
            revokedAt: null,
            expiresAt: { gt: now },
            idleExpires: { gt: now }
          }
        }).then((active) => {
          if (!active) void close();
        }).catch(() => void close());
      }, 30_000);
      socket.on("close", () => void close());
      socket.on("error", () => void close());
    })().catch((error: unknown) => {
      app.log.warn({ roomId, error: error instanceof Error ? error.message : "unknown" }, "Room websocket authorization failed");
      void close();
    });
  });
});

async function initializeStorage(): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      try {
        await s3.send(new HeadBucketCommand({ Bucket: bucket }));
      } catch {
        await s3.send(new CreateBucketCommand({ Bucket: bucket }));
      }
      return;
    } catch (error) {
      if (attempt === 29) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

await initializeStorage();
const port = Number(process.env.PORT || 4000);
await app.listen({ port, host: "0.0.0.0" });

const shutdown = async () => {
  await app.close();
  await documentQueue.close();
  await redis.quit();
  await prisma.$disconnect();
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
