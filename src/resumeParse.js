// Text extraction from uploaded resume files (PDF, plain text, JSON)

import { createRequire } from "module";

const require = createRequire(import.meta.url);
const pdfParse = require("pdf-parse");

const MAX_FILE_BYTES = 5 * 1024 * 1024;

export { MAX_FILE_BYTES };

export async function extractTextFromFile(buffer, originalname = "") {
  const name = (originalname || "").toLowerCase();

  if (name.endsWith(".pdf") || isPdfBuffer(buffer)) {
    return extractPdfText(buffer);
  }

  if (name.endsWith(".json")) {
    const raw = buffer.toString("utf8");
    try {
      const obj = JSON.parse(raw);
      const t =
        obj.text ||
        obj.resume ||
        obj.content ||
        Object.values(obj)
          .filter(v => typeof v === "string")
          .join("\n");
      return (t || raw).trim();
    } catch {
      return raw.trim();
    }
  }

  return buffer.toString("utf8").trim();
}

function isPdfBuffer(buf) {
  if (!buf || buf.length < 5) return false;
  return (
    buf[0] === 0x25 &&
    buf[1] === 0x50 &&
    buf[2] === 0x44 &&
    buf[3] === 0x46 &&
    buf[4] === 0x2d
  );
}

async function extractPdfText(buffer) {
  const data = await pdfParse(buffer);
  return (data?.text || "").trim();
}
