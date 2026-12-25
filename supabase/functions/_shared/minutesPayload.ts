import { canonical, contentMatches, metadata } from "./chatPolicy.ts";

const allowed = new Set(["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "jpg", "jpeg", "png", "webp", "txt", "zip"]);
export function validateMinutesPayload(filename: string, claimed: string, declared: string, bytes: Uint8Array): boolean {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (!allowed.has(ext)) return false;
  const mime = canonical(filename, claimed);
  if (!mime || mime !== claimed || canonical(filename, declared) !== mime || metadata(filename, mime, bytes.length)) return false;
  if (!contentMatches(bytes, mime)) return false;
  if (mime === "text/plain") {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) return false;
    } catch { return false; }
  }
  return true;
}
