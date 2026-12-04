import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { translateSpreadsheet } from "../src/spreadsheet-translation.ts";

test("spreadsheet translation preserves cell formatting, formulas, and hyperlinks", async () => {
  const source = new ExcelJS.Workbook();
  const sheet = source.addWorksheet("Report");
  sheet.getCell("A1").value = "Revenue";
  sheet.getCell("A1").font = { bold: true, color: { argb: "FFFF0000" } };
  sheet.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF00FF00" } };
  sheet.getCell("B1").value = { formula: "1+1", result: 2 };
  sheet.getCell("C1").value = { text: "Website", hyperlink: "https://example.com" };
  sheet.getCell("D1").value = { richText: [{ text: "Technical", font: { italic: true } }] };
  const input = Buffer.from(await source.xlsx.writeBuffer());
  const progress = [];

  const output = await translateSpreadsheet(
    input,
    async (text) => `translated:${text}`,
    async (completed, total) => progress.push([completed, total])
  );
  const result = new ExcelJS.Workbook();
  await result.xlsx.load(output);
  const translatedSheet = result.getWorksheet("Report");

  assert.equal(translatedSheet.getCell("A1").value, "translated:Revenue");
  assert.equal(translatedSheet.getCell("A1").font.bold, true);
  assert.equal(translatedSheet.getCell("A1").font.color.argb, "FFFF0000");
  assert.equal(translatedSheet.getCell("A1").fill.fgColor.argb, "FF00FF00");
  assert.equal(translatedSheet.getCell("B1").formula, "1+1");
  assert.equal(translatedSheet.getCell("B1").result, 2);
  assert.equal(translatedSheet.getCell("C1").text, "translated:Website");
  assert.equal(translatedSheet.getCell("C1").hyperlink, "https://example.com");
  assert.equal(translatedSheet.getCell("D1").value.richText[0].text, "translated:Technical");
  assert.equal(translatedSheet.getCell("D1").value.richText[0].font.italic, true);
  assert.deepEqual(progress, [[1, 3], [2, 3], [3, 3]]);
});

test("spreadsheet translation rejects oversized text cells before translation", async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Large").getCell("A1").value = "x".repeat(8001);
  const input = Buffer.from(await workbook.xlsx.writeBuffer());

  await assert.rejects(
    translateSpreadsheet(input, async () => assert.fail("oversized cell must not be sent"), async () => {}),
    /DOCUMENT_TRANSLATION_LIMIT/
  );
});
