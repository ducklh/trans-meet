import yauzl, { type ZipFile } from "yauzl";

export async function validateDocxArchive(buffer: Buffer): Promise<void> {
  const zip = await new Promise<ZipFile>((resolve, reject) => {
    yauzl.fromBuffer(
      buffer,
      { lazyEntries: true, autoClose: false, validateEntrySizes: true },
      (error, archive) => error || !archive ? reject(error || new Error("INVALID_DOCX_ARCHIVE")) : resolve(archive)
    );
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const maxEntries = 1000;
      const maxUncompressedBytes = 50 * 1024 * 1024;
      let entryCount = 0;
      let declaredTotal = 0;
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        zip.close();
        reject(error);
      };
      zip.once("error", fail);
      zip.once("end", () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });
      zip.on("entry", (entry) => {
        if (entry.fileName.endsWith("/")) {
          zip.readEntry();
          return;
        }
        entryCount++;
        declaredTotal += entry.uncompressedSize;
        if (entryCount > maxEntries) return fail(new Error("DOCX_ENTRY_LIMIT"));
        if (entry.uncompressedSize > maxUncompressedBytes || declaredTotal > maxUncompressedBytes) {
          return fail(new Error("DOCX_UNCOMPRESSED_LIMIT"));
        }
        zip.openReadStream(entry, (error, stream) => {
          if (error || !stream) return fail(error || new Error("INVALID_DOCX_ENTRY"));
          let actualSize = 0;
          stream.on("data", (chunk: Buffer) => {
            actualSize += chunk.length;
            if (actualSize > entry.uncompressedSize || actualSize > maxUncompressedBytes) {
              stream.destroy();
              fail(new Error("DOCX_UNCOMPRESSED_LIMIT"));
            }
          });
          stream.once("error", fail);
          stream.once("end", () => {
            if (!settled) zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  } finally {
    if (zip.isOpen) zip.close();
  }
}

export async function validateSpreadsheetArchive(buffer: Buffer): Promise<void> {
  if (buffer.subarray(0, 2).toString() !== "PK") {
    throw new Error("INVALID_XLSX_ARCHIVE");
  }
  await validateDocxArchive(buffer);
}
