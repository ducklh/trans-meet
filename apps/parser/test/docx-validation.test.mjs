import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { validateDocxArchive, validateSpreadsheetArchive } from "../dist/docx-validation.js";

test("accepts a small DOCX archive", async () => {
  const zip = new JSZip();
  zip.file("word/document.xml", "<w:document/>");
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  await assert.doesNotReject(validateDocxArchive(buffer));
});

test("rejects archives with too much decompressed content", async () => {
  const zip = new JSZip();
  zip.file("word/document.xml", "x".repeat(50 * 1024 * 1024 + 1));
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  await assert.rejects(validateDocxArchive(buffer), /DOCX_UNCOMPRESSED_LIMIT/);
});

test("rejects archives with too many entries", async () => {
  const zip = new JSZip();
  for (let index = 0; index < 1001; index++) zip.file(`word/${index}.xml`, "x");
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  await assert.rejects(validateDocxArchive(buffer), /DOCX_ENTRY_LIMIT/);
});

test("validates spreadsheet zip archives and rejects non-xlsx input", async () => {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", "<workbook/>");
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  await assert.doesNotReject(validateSpreadsheetArchive(buffer));
  await assert.rejects(validateSpreadsheetArchive(Buffer.from("not an xlsx")), /INVALID_XLSX_ARCHIVE/);
});
