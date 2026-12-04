import { Queue, Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import { PrismaClient } from "@prisma/client";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client
} from "@aws-sdk/client-s3";
import { createHash, randomUUID } from "node:crypto";
import { Socket } from "node:net";
import { Document, Packer, Paragraph, TextRun } from "docx";
import { getTranslationProvider, ProviderError, translateWithProtections } from "@trans-meet/translation-provider";
import { translateSpreadsheet } from "./spreadsheet-translation.js";

const prisma = new PrismaClient();
const connection = new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
  maxRetriesPerRequest: null,
  enableReadyCheck: false
});
const documentQueue = new Queue("documents", { connection });
const storage = new S3Client({
  endpoint: process.env.MINIO_ENDPOINT || "http://localhost:9000",
  region: "us-east-1",
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.MINIO_ACCESS_KEY || "local-minio-access",
    secretAccessKey: process.env.MINIO_SECRET_KEY || "local-only-minio-secret"
  }
});
const bucket = process.env.MINIO_BUCKET || "trans-meet";
const spreadsheetMimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function scanWithClamAv(buffer: Buffer): Promise<void> {
  const socket = new Socket();
  const host = process.env.CLAMAV_HOST || "clamav";
  const port = Number(process.env.CLAMAV_PORT || 3310);
  const result = await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("ClamAV scan timeout"));
    }, 20_000);
    socket.connect(port, host, () => {
      socket.write(`zINSTREAM\0`);
      let offset = 0;
      while (offset < buffer.length) {
        const part = buffer.subarray(offset, Math.min(offset + 64 * 1024, buffer.length));
        const size = Buffer.alloc(4);
        size.writeUInt32BE(part.length);
        socket.write(size);
        socket.write(part);
        offset += part.length;
      }
      socket.write(Buffer.alloc(4));
    });
    socket.on("data", (chunk) => {
      chunks.push(chunk);
      if (chunk.includes(0)) {
        clearTimeout(timer);
        const response = Buffer.concat(chunks).toString("utf8");
        socket.destroy();
        resolve(response);
      }
    });
    socket.on("end", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  if (!result.includes("OK")) {
    throw new Error(result.includes("FOUND") ? "MALWARE_DETECTED" : "CLAMAV_SCAN_FAILED");
  }
}

async function translate(text: string, targetLanguage: string, sourceLanguage?: string): Promise<string> {
  const result = await translateWithProtections(getTranslationProvider(), {
    text,
    sourceLanguage,
    targetLanguage
  });
  return result.translatedText;
}

function splitBlocks(text: string): string[] {
  const paragraphs = text.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  const blocks: string[] = [];
  let current = "";
  for (const paragraph of paragraphs) {
    if (paragraph.length > 8000) {
      if (current) blocks.push(current);
      current = "";
      for (let i = 0; i < paragraph.length; i += 8000) blocks.push(paragraph.slice(i, i + 8000));
      continue;
    }
    if ((current + "\n\n" + paragraph).length > 8000) {
      blocks.push(current);
      current = paragraph;
    } else {
      current = current ? `${current}\n\n${paragraph}` : paragraph;
    }
  }
  if (current) blocks.push(current);
  return blocks;
}

async function extractText(buffer: Buffer, mimeType: string): Promise<string> {
  const response = await fetch(`${process.env.PARSER_URL || "http://document-parser:4100"}/extract`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: buffer.toString("base64"), mimeType }),
    signal: AbortSignal.timeout(30_000)
  });
  if (!response.ok) throw new Error("DOCUMENT_PARSE_FAILED");
  const result = await response.json() as { text?: string };
  if (!result.text) throw new Error("NO_TEXT");
  return result.text;
}

async function validateSpreadsheet(buffer: Buffer): Promise<void> {
  const response = await fetch(`${process.env.PARSER_URL || "http://document-parser:4100"}/validate-xlsx`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: buffer.toString("base64") }),
    signal: AbortSignal.timeout(30_000)
  });
  if (!response.ok) {
    throw new Error(response.status === 413 ? "DOCUMENT_TRANSLATION_LIMIT" : "DOCUMENT_PARSE_FAILED");
  }
}

async function transitionDocument(
  jobId: string,
  from: string,
  to: string,
  progress: number
): Promise<boolean> {
  const result = await prisma.documentJob.updateMany({
    where: { id: jobId, deletedAt: null, status: from },
    data: { status: to, progress }
  });
  return result.count > 0;
}

async function processDocument(job: Job<{ jobId: string }>): Promise<void> {
  const record = await prisma.documentJob.findUnique({ where: { id: job.data.jobId } });
  if (!record || record.deletedAt || !record.snapshotKey || record.status === "DELETED") return;
  const snapshotKey = record.snapshotKey;
  try {
    if (!(await transitionDocument(record.id, "QUEUED", "SCANNING", 5))) return;
    const object = await storage.send(new GetObjectCommand({ Bucket: bucket, Key: snapshotKey }));
    if (!object.Body) throw new Error("OBJECT_MISSING");
    const buffer = Buffer.from(await object.Body.transformToByteArray());
    if (buffer.length > 20 * 1024 * 1024) throw new Error("FILE_TOO_LARGE");
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    const updated = await prisma.documentJob.updateMany({
      where: { id: record.id, deletedAt: null, status: "SCANNING" },
      data: { sha256, sizeBytes: buffer.length, progress: 10 }
    });
    if (!updated.count) return;
    await scanWithClamAv(buffer);

    if (!(await transitionDocument(record.id, "SCANNING", "EXTRACTING", 20))) return;
    let output: Buffer;
    let outputMimeType: string;
    let outputExtension: string;
    if (record.mimeType === spreadsheetMimeType) {
      await validateSpreadsheet(buffer);
      if (!(await transitionDocument(record.id, "EXTRACTING", "TRANSLATING", 25))) return;
      output = await translateSpreadsheet(
        buffer,
        (text) => translate(text, record.targetLanguage, record.sourceLanguage || undefined),
        async (completed, total) => {
          const progress = await prisma.documentJob.updateMany({
            where: { id: record.id, deletedAt: null, status: "TRANSLATING" },
            data: { progress: Math.min(90, 25 + Math.round((completed / total) * 65)) }
          });
          if (!progress.count) throw new Error("DOCUMENT_CANCELLED");
        }
      );
      outputMimeType = spreadsheetMimeType;
      outputExtension = "xlsx";
    } else {
      const text = await extractText(buffer, record.mimeType);
      const blocks = splitBlocks(text);
      if (!blocks.length) throw new Error("NO_TEXT");
      if (blocks.length > 100) throw new Error("DOCUMENT_TRANSLATION_LIMIT");
      const translated: string[] = [];
      if (!(await transitionDocument(record.id, "EXTRACTING", "TRANSLATING", 25))) return;
      for (let i = 0; i < blocks.length; i++) {
        const result = await translate(blocks[i]!, record.targetLanguage, record.sourceLanguage || undefined);
        translated.push(result);
        const progress = await prisma.documentJob.updateMany({
          where: { id: record.id, deletedAt: null, status: "TRANSLATING" },
          data: { progress: Math.min(90, 25 + Math.round(((i + 1) / blocks.length) * 65)) }
        });
        if (!progress.count) return;
      }
      if (translated.length !== blocks.length) throw new Error("INCOMPLETE_TRANSLATION");
      const children = translated.flatMap((block) =>
        block.split(/\n{2,}/).map((paragraph) => new Paragraph({ children: [new TextRun(paragraph)] }))
      );
      output = await Packer.toBuffer(new Document({ sections: [{ children }] }));
      outputMimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      outputExtension = "docx";
    }
    const stillActive = await prisma.documentJob.findFirst({
      where: { id: record.id, deletedAt: null, status: "TRANSLATING" }
    });
    if (!stillActive) return;
    const resultKey = `private/${record.userId}/${record.id}/result-${randomUUID()}.${outputExtension}`;
    await storage.send(new PutObjectCommand({
      Bucket: bucket,
      Key: resultKey,
      Body: output,
      ContentLength: output.length,
      ContentType: outputMimeType
    }));
    const completed = await prisma.documentJob.updateMany({
      where: { id: record.id, deletedAt: null, status: "TRANSLATING" },
      data: { resultKey, progress: 100, status: "COMPLETED" }
    });
    if (!completed.count) {
      await storage.send(new DeleteObjectCommand({ Bucket: bucket, Key: resultKey }));
      return;
    }
    try {
      await storage.send(new DeleteObjectCommand({ Bucket: bucket, Key: record.snapshotKey }));
    } catch (error) {
      console.error(JSON.stringify({ event: "document_source_cleanup_failed", jobId: record.id, error: error instanceof Error ? error.message : "unknown" }));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "DOCUMENT_FAILED";
    const errorCode = error instanceof ProviderError
      ? error.code
      : /^[A-Z_]+$/.test(message) ? message.slice(0, 48) : "DOCUMENT_FAILED";
    await prisma.documentJob.updateMany({
      where: { id: record.id, deletedAt: null, status: { notIn: ["COMPLETED", "DELETED"] } },
      data: {
        status: errorCode === "MALWARE_DETECTED" ? "QUARANTINED" : "FAILED",
        errorCode
      }
    });
  }
}

const worker = new Worker("documents", processDocument, {
  connection,
  concurrency: 2,
  limiter: { max: 5, duration: 60_000 }
});

worker.on("failed", (job, error) => {
  console.error(JSON.stringify({ event: "document_job_failed", jobId: job?.id, error: error.message }));
});
worker.on("error", (error) => console.error(JSON.stringify({ event: "worker_error", error: error.message })));

const cleanupExpired = async () => {
  const expired = await prisma.documentJob.findMany({
    where: {
      expiresAt: { lte: new Date() },
      OR: [
        { deletedAt: null },
        { incomingKey: { not: null } },
        { snapshotKey: { not: null } },
        { resultKey: { not: null } }
      ]
    },
    take: 100
  });
  for (const job of expired) {
    await prisma.documentJob.update({ where: { id: job.id }, data: { status: "DELETED", deletedAt: new Date() } });
    await documentQueue.remove(job.id).catch((error: unknown) => {
      console.error(JSON.stringify({
        event: "expired_document_queue_removal_failed",
        jobId: job.id,
        error: error instanceof Error ? error.message : "unknown"
      }));
    });
    for (const key of [job.incomingKey, job.snapshotKey, job.resultKey]) {
      if (key) await storage.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    }
    await prisma.documentJob.update({
      where: { id: job.id },
      data: { incomingKey: null, snapshotKey: null, resultKey: null }
    });
  }
};
const cleanupTimer = setInterval(() => {
  void cleanupExpired().catch((error: unknown) =>
    console.error(JSON.stringify({ event: "document_cleanup_failed", error: error instanceof Error ? error.message : "unknown" }))
  );
}, 60 * 60 * 1000);

const shutdown = async () => {
  clearInterval(cleanupTimer);
  await worker.close();
  await documentQueue.close();
  storage.destroy();
  await connection.quit();
  await prisma.$disconnect();
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

console.info(JSON.stringify({ event: "document_worker_ready" }));
