import { SaxesParser } from "saxes";
import { MAX_BYTES, supportedFileName } from "../claim-files.ts";

/**
 * Content-based file verification for claim evidence (API_README: JPG, JPEG, PNG, WEBP, SVG, PDF,
 * TXT; 10 MB each). The browser's MIME type is ignored and the extension must agree with the bytes.
 * Unsafe files are rejected rather than rewritten, so the stored bytes are exactly what the analyst
 * supplied and exactly what the engine receives.
 */
export type FileKind = "IMAGE" | "PDF" | "TEXT";
export type Detected = { kind: FileKind; mime: string; extension: string; width?: number; height?: number };
export class FileRejected extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

export const MAX_SIDE = 12_000;
export const MAX_PIXELS = 50_000_000;
const reject = (reason: string): never => {
  throw new FileRejected(reason);
};

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);

function checkDimensions(width: number, height: number) {
  if (!width || !height) reject("image dimensions could not be read");
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) reject("image dimensions are too large");
  return { width, height };
}

function pngSize(b: Uint8Array) {
  if (b.length < 24 || ascii(b, 12, 16) !== "IHDR") reject("corrupt PNG");
  return checkDimensions(u32be(b, 16), u32be(b, 20));
}

function jpegSize(b: Uint8Array) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) reject("corrupt JPEG");
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = u16be(b, i + 2);
    if (len < 2) reject("corrupt JPEG");
    // SOF0-SOF15 except DHT (C4), JPG (C8) and DAC (CC) carry the frame size.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return checkDimensions(u16be(b, i + 7), u16be(b, i + 5));
    i += 2 + len;
  }
  return reject("corrupt JPEG");
}

function webpSize(b: Uint8Array) {
  const chunk = ascii(b, 12, 16);
  if (chunk === "VP8 " && b.length >= 30) return checkDimensions(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
  if (chunk === "VP8L" && b.length >= 25 && b[20] === 0x2f) {
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    return checkDimensions((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
  }
  if (chunk === "VP8X" && b.length >= 30) return checkDimensions(u24le(b, 24) + 1, u24le(b, 27) + 1);
  return reject("corrupt WEBP");
}

function utf8(b: Uint8Array, what: string) {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return reject(what + " is not valid UTF-8 text");
  }
  // Text evidence may contain tabs, line breaks and form feeds, but no other control characters.
  if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)) reject(what + " contains binary control characters");
  return text.replace(/^﻿/, "");
}

/** PDF features that run code or carry other files. Rejected outright; PDFs are never rendered inline. */
const PDF_ACTIVE = /\/(JavaScript|JS|Launch|EmbeddedFiles?|RichMedia|XFA|SubmitForm|ImportData)\b/;

function checkPdf(b: Uint8Array) {
  // latin1 keeps a 1:1 byte mapping, so binary streams cannot hide or fake the markers below.
  const text = new TextDecoder("latin1").decode(b);
  if (!text.trimEnd().endsWith("%%EOF") && !text.slice(-2048).includes("%%EOF")) reject("PDF is truncated");
  if (PDF_ACTIVE.test(text)) reject("PDF contains active content (scripts, launch actions or embedded files)");
}

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
/** Static drawing elements only: no script, foreignObject, image, animation, iframe or embedded HTML. */
const SVG_ELEMENTS = new Set([
  "svg", "g", "defs", "title", "desc", "metadata", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "textPath", "linearGradient", "radialGradient", "stop", "clipPath", "mask", "pattern", "symbol", "use",
  "marker", "filter", "feGaussianBlur", "feOffset", "feBlend", "feColorMatrix", "feFlood", "feComposite", "feMerge", "feMergeNode", "style",
]);
const LOCAL_REF = /^#[A-Za-z_][\w.-]*$/;
const UNSAFE_VALUE = /javascript:|vbscript:|data:|@import|expression\s*\(|url\(\s*['"]?(?!#)/i;

function checkSvg(b: Uint8Array) {
  const text = utf8(b, "SVG");
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) reject("SVG contains a DTD or entity declaration");
  const parser = new SaxesParser({ xmlns: true, position: false });
  let depth = 0,
    root = false,
    inStyle = false;
  parser.on("error", () => reject("SVG is not well-formed XML"));
  parser.on("doctype", () => reject("SVG contains a DTD"));
  parser.on("processinginstruction", () => reject("SVG contains processing instructions"));
  parser.on("opentag", (tag) => {
    if (depth++ === 0) {
      if (tag.local !== "svg" || tag.uri !== SVG_NS) reject("file is not an SVG document");
      root = true;
    }
    if (tag.uri !== SVG_NS || !SVG_ELEMENTS.has(tag.local)) reject(`SVG element <${tag.name}> is not allowed`);
    inStyle = tag.local === "style";
    for (const a of Object.values(tag.attributes)) {
      const name = a.local.toLowerCase();
      if (name.startsWith("on")) reject("SVG contains an event handler");
      if (a.uri && ![XLINK_NS, "http://www.w3.org/XML/1998/namespace", "http://www.w3.org/2000/xmlns/"].includes(a.uri))
        reject("SVG uses a foreign attribute namespace");
      if (name === "href" && !LOCAL_REF.test(a.value.trim())) reject("SVG references an external resource");
      if (UNSAFE_VALUE.test(a.value)) reject("SVG contains an unsafe URL or style");
    }
  });
  parser.on("text", (t) => {
    if (inStyle && UNSAFE_VALUE.test(t)) reject("SVG contains an unsafe URL or style");
  });
  parser.on("cdata", (t) => {
    if (UNSAFE_VALUE.test(t)) reject("SVG contains an unsafe URL or style");
  });
  parser.on("closetag", () => {
    inStyle = false;
    depth--;
  });
  parser.write(text).close();
  if (!root) reject("file is not an SVG document");
}

const byExtension: Record<string, string> = { jpg: "jpeg", jpeg: "jpeg", png: "png", webp: "webp", svg: "svg", pdf: "pdf", txt: "txt" };

/** Verifies name, size and content. Throws FileRejected with an analyst-safe reason. */
export function detectFile(name: string, bytes: Uint8Array): Detected {
  if (name.length > 255 || !supportedFileName.test(name)) reject("unsupported file name or extension");
  if (!bytes.length) reject("file is empty");
  if (bytes.length > MAX_BYTES) reject("larger than 10 MB");
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  const expected = byExtension[extension];
  const head = bytes.subarray(0, 16);
  let format: string;
  if (startsWith(head, [0xff, 0xd8, 0xff])) format = "jpeg";
  else if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) format = "png";
  else if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") format = "webp";
  else if (ascii(head, 0, 5) === "%PDF-") format = "pdf";
  else if (startsWith(head, [0x1f, 0x8b]) || startsWith(head, [0x50, 0x4b, 0x03, 0x04]) || startsWith(head, [0x47, 0x49, 0x46]) || startsWith(head, [0x4d, 0x5a]))
    return reject("file content is a compressed, archive, GIF or executable format");
  else format = expected === "svg" ? "svg" : "txt";
  if (format !== expected) reject(`content is ${format.toUpperCase()}, not .${extension}`);
  switch (format) {
    case "jpeg":
      return { kind: "IMAGE", mime: "image/jpeg", extension, ...jpegSize(bytes) };
    case "png":
      return { kind: "IMAGE", mime: "image/png", extension, ...pngSize(bytes) };
    case "webp":
      return { kind: "IMAGE", mime: "image/webp", extension, ...webpSize(bytes) };
    case "pdf":
      checkPdf(bytes);
      return { kind: "PDF", mime: "application/pdf", extension };
    case "svg":
      checkSvg(bytes);
      return { kind: "IMAGE", mime: "image/svg+xml", extension };
    default:
      utf8(bytes, "Text file");
      return { kind: "TEXT", mime: "text/plain", extension };
  }
}
