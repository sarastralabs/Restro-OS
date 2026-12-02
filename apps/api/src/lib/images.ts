// Image uploads (restaurant logos, dish photos): the real type is read from the file's first bytes, never trusted
// from the browser. Only PNG, JPEG and WebP. SVG is refused because it can carry scripts.
import { badRequest } from "./http.ts";

export type ImageMime = "image/png" | "image/jpeg" | "image/webp";

export function sniffImage(buf: Buffer): ImageMime | null {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

/** Decodes a base64 (or data: URL) image and checks size and type. */
export function decodeImage(base64: string, maxBytes: number, what = "The image"): { data: Buffer; mime: ImageMime } {
  const data = Buffer.from(base64.replace(/^data:[^,]+,/, ""), "base64");
  if (data.length > maxBytes) throw badRequest(`${what} must be ${Math.round(maxBytes / 1000)} KB or smaller`);
  const mime = sniffImage(data);
  if (!mime) throw badRequest(`${what} must be a PNG, JPEG or WebP image`);
  return { data, mime };
}
