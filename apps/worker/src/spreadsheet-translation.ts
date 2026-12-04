import ExcelJS from "exceljs";
import { Readable } from "node:stream";

const MAX_SPREADSHEET_CELLS = 5000;
const MAX_CELL_CHARACTERS = 8000;

type Translation = (text: string) => Promise<string>;
type Progress = (completed: number, total: number) => Promise<void>;

function isRichText(value: unknown): value is { richText: ExcelJS.RichText[] } {
  return typeof value === "object" &&
    value !== null &&
    "richText" in value &&
    Array.isArray(value.richText);
}

function isHyperlink(value: unknown): value is ExcelJS.CellHyperlinkValue {
  return typeof value === "object" &&
    value !== null &&
    "text" in value &&
    typeof value.text === "string" &&
    "hyperlink" in value &&
    typeof value.hyperlink === "string";
}

async function translateCellText(text: string, translate: Translation): Promise<string> {
  if (!text.trim()) return text;
  if (text.length > MAX_CELL_CHARACTERS) throw new Error("DOCUMENT_TRANSLATION_LIMIT");
  const leading = text.match(/^\s*/)?.[0] || "";
  const trailing = text.match(/\s*$/)?.[0] || "";
  const end = trailing ? text.length - trailing.length : text.length;
  return `${leading}${await translate(text.slice(leading.length, end))}${trailing}`;
}

export async function translateSpreadsheet(
  buffer: Buffer,
  translate: Translation,
  onProgress: Progress
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.read(Readable.from([buffer]));
  const cells: ExcelJS.Cell[] = [];
  for (const worksheet of workbook.worksheets) {
    worksheet.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        const value: unknown = cell.value;
        if (
          typeof value === "string" ||
          isRichText(value) ||
          isHyperlink(value)
        ) cells.push(cell);
      });
    });
  }
  if (!cells.length) throw new Error("NO_TEXT");
  if (cells.length > MAX_SPREADSHEET_CELLS) throw new Error("DOCUMENT_TRANSLATION_LIMIT");

  for (let index = 0; index < cells.length; index++) {
    const cell = cells[index]!;
    const value: unknown = cell.value;
    if (typeof value === "string") {
      cell.value = await translateCellText(value, translate);
    } else if (isRichText(value)) {
      cell.value = {
        richText: await Promise.all(value.richText.map(async (run) => ({
          ...run,
          text: await translateCellText(run.text, translate)
        })))
      };
    } else if (isHyperlink(value)) {
      cell.value = {
        ...value,
        text: await translateCellText(value.text, translate)
      };
    }
    await onProgress(index + 1, cells.length);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
