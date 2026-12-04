import Fastify from "fastify";
import pdfParse from "pdf-parse";
import mammoth from "mammoth";
import { validateDocxArchive, validateSpreadsheetArchive } from "./docx-validation.js";

const app = Fastify({ bodyLimit: 28 * 1024 * 1024, logger: false });

app.get("/health", async () => ({ status: "ok" }));

app.post<{ Body: { data?: string } }>("/validate-xlsx", async (request, reply) => {
  const encoded = request.body?.data;
  if (typeof encoded !== "string") {
    return reply.code(400).send({ error: "Invalid spreadsheet." });
  }
  const buffer = Buffer.from(encoded, "base64");
  if (!buffer.length || buffer.length > 20 * 1024 * 1024) {
    return reply.code(413).send({ error: "Spreadsheet size is invalid." });
  }
  try {
    await validateSpreadsheetArchive(buffer);
    return { valid: true };
  } catch (error) {
    const limitExceeded = error instanceof Error && error.message.endsWith("_LIMIT");
    return reply.code(limitExceeded ? 413 : 400).send({
      error: limitExceeded ? "Spreadsheet archive limits exceeded." : "Spreadsheet could not be safely validated."
    });
  }
});

app.post<{ Body: { data?: string; mimeType?: string } }>("/extract", async (request, reply) => {
  const encoded = request.body?.data;
  const mimeType = request.body?.mimeType;
  if (!encoded || !["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(mimeType || "")) {
    return reply.code(400).send({ error: "Unsupported document." });
  }
  const buffer = Buffer.from(encoded, "base64");
  if (buffer.length === 0 || buffer.length > 20 * 1024 * 1024) {
    return reply.code(413).send({ error: "Document size is invalid." });
  }
  try {
    let text: string;
    if (mimeType === "application/pdf") {
      if (buffer.subarray(0, 5).toString() !== "%PDF-") return reply.code(400).send({ error: "Invalid PDF." });
      const parsed = await pdfParse(buffer);
      if (parsed.numpages > 200) return reply.code(400).send({ error: "PDF page limit exceeded." });
      text = parsed.text;
    } else {
      if (buffer.subarray(0, 2).toString() !== "PK") return reply.code(400).send({ error: "Invalid DOCX." });
      await validateDocxArchive(buffer);
      const result = await mammoth.extractRawText({ buffer });
      text = result.value;
    }
    if (!text.trim() || text.length > 5 * 1024 * 1024) {
      return reply.code(400).send({ error: "Document has no text or exceeds extracted text limit." });
    }
    return { text };
  } catch {
    return reply.code(400).send({ error: "Document could not be safely extracted." });
  }
});

await app.listen({ port: 4100, host: "0.0.0.0" });
