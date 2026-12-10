import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat, symlink, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import samples from "../../../../../data/synthetic-dataset/claims.json" with { type: "json" };
import { detectFile, FileRejected, MAX_SIDE } from "./detect.ts";
import { LocalFileStorage, StorageError, storageKey, storageRoot } from "./storage.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: (number[] | Uint8Array)[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const be16 = (n: number) => [(n >>> 8) & 255, n & 255];
const le24 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];

const png = (w = 640, h = 480) => cat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], be32(13), enc("IHDR"), be32(w), be32(h), [8, 2, 0, 0, 0], be32(0));
const jpeg = (w = 800, h = 600) =>
  cat([0xff, 0xd8, 0xff, 0xe0], be16(16), enc("JFIF"), [0, 1, 1, 0, 0, 1, 0, 1, 0, 0], [0xff, 0xc0], be16(17), [8], be16(h), be16(w), [3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1], [0xff, 0xd9]);
const webp = (w = 1024, h = 768) => cat(enc("RIFF"), [30, 0, 0, 0], enc("WEBPVP8X"), [10, 0, 0, 0], [0, 0, 0, 0], le24(w - 1), le24(h - 1));
const pdf = (body = "1 0 obj << /Type /Catalog >> endobj") => enc(`%PDF-1.7\n${body}\ntrailer << /Root 1 0 R >>\n%%EOF\n`);
const svg = (inner: string, attrs = "") => enc(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"${attrs}>${inner}</svg>`);
const rejected = (name: string, bytes: Uint8Array, pattern?: RegExp) =>
  assert.throws(() => detectFile(name, bytes), (e: unknown) => e instanceof FileRejected && (!pattern || pattern.test(e.reason)));

test("valid JPEG, PNG, WEBP, PDF and TXT are identified from their bytes with dimensions", () => {
  assert.deepEqual(detectFile("photo.JPG", jpeg()), { kind: "IMAGE", mime: "image/jpeg", extension: "jpg", width: 800, height: 600 });
  assert.deepEqual(detectFile("photo.jpeg", jpeg()).mime, "image/jpeg");
  assert.deepEqual(detectFile("damage.png", png()), { kind: "IMAGE", mime: "image/png", extension: "png", width: 640, height: 480 });
  assert.deepEqual(detectFile("side.webp", webp()), { kind: "IMAGE", mime: "image/webp", extension: "webp", width: 1024, height: 768 });
  assert.equal(detectFile("estimate.pdf", pdf()).mime, "application/pdf");
  assert.equal(detectFile("note.txt", enc("Montant total TTC : 1 850,00 €\n\tligne")).kind, "TEXT");
});

test("the official synthetic sample files pass the same validation", async () => {
  const names = new Set(samples.flatMap((s) => s.attachments.map((a) => a.split("/").at(-1)!)));
  for (const name of names) {
    const bytes = new Uint8Array(await readFile(new URL("../../../../../data/sample-claim/" + name, import.meta.url)));
    assert.doesNotThrow(() => detectFile(name, bytes), name);
  }
});

test("MIME spoofing and extension mismatches are rejected", () => {
  rejected("photo.png", jpeg(), /JPEG/);
  rejected("photo.jpg", png(), /PNG/);
  rejected("estimate.pdf", enc("not a pdf"), /TXT/);
  rejected("note.txt", pdf(), /PDF/);
  rejected("photo.svg", png());
  rejected("archive.txt", cat([0x50, 0x4b, 0x03, 0x04], enc("zip")), /archive/);
  rejected("program.txt", cat([0x4d, 0x5a, 0x90, 0]), /executable/);
  rejected("photo.gif", enc("GIF89a"), /unsupported/);
});

test("unsupported names, traversal names, empty and oversized files are rejected", () => {
  for (const name of ["../../etc/passwd.txt", "..\\x.txt", "a/b.png", "evil.exe", "noext", "x\u0000.txt", "a".repeat(300) + ".txt"])
    rejected(name, enc("hello"), /unsupported/);
  rejected("empty.txt", new Uint8Array(), /empty/);
  rejected("big.txt", new Uint8Array(10 * 1024 * 1024 + 1).fill(65), /10 MB/);
});

test("image dimension bombs and corrupt headers are rejected", () => {
  rejected("huge.png", png(MAX_SIDE + 1, 10), /too large/);
  rejected("huge.png", png(10_000, 10_000), /too large/);
  rejected("huge.jpg", jpeg(65_000, 65_000), /too large/);
  rejected("huge.webp", webp(16_000, 4), /too large/);
  rejected("zero.png", png(0, 10), /dimensions/);
  rejected("cut.png", png().subarray(0, 12), /corrupt/);
});

test("PDFs with active content and binary text are rejected", () => {
  rejected("x.pdf", pdf("<< /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >>"), /active content/);
  rejected("x.pdf", pdf("<< /S /Launch /F (cmd.exe) >>"), /active content/);
  rejected("x.pdf", pdf("<< /EmbeddedFiles 3 0 R >>"), /active content/);
  rejected("x.pdf", enc("%PDF-1.7\n1 0 obj"), /truncated/);
  rejected("x.txt", cat(enc("abc"), [0], enc("def")), /control/);
  rejected("x.txt", cat([0xc3, 0x28]), /UTF-8/);
});

test("safe synthetic SVGs pass; malicious SVGs are rejected", () => {
  assert.equal(detectFile("ok.svg", svg('<defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs><rect fill="url(#g)" width="5" height="5"/><use href="#g"/><title>t</title>')).mime, "image/svg+xml");
  const bad: [string, RegExp][] = [
    ['<script>alert(1)</script>', /script/],
    ['<rect onload="alert(1)"/>', /event handler/],
    ['<a href="javascript:alert(1)"><rect/></a>', /<a>/],
    ['<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>', /foreignObject/],
    ['<image href="https://evil.example/x.png"/>', /image/],
    ['<use href="https://evil.example/s.svg#a"/>', /external/],
    ['<use xlink:href="data:image/svg+xml;base64,AAA" xmlns:xlink="http://www.w3.org/1999/xlink"/>', /external/],
    ['<rect style="fill:url(https://evil.example/t)"/>', /unsafe/],
    ['<style>@import url("https://evil.example/x.css");</style>', /unsafe/],
    ['<animate attributeName="href" to="javascript:alert(1)"/>', /animate/],
    ['<iframe src="https://evil.example"/>', /iframe/],
  ];
  for (const [inner, reason] of bad) rejected("bad.svg", svg(inner), reason);
  rejected("xxe.svg", enc('<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>'), /DTD/);
  rejected("pi.svg", enc('<?xml-stylesheet href="https://evil.example/x.xsl"?><svg xmlns="http://www.w3.org/2000/svg"/>'), /processing/);
  rejected("html.svg", enc("<html><body><script>alert(1)</script></body></html>"), /not an SVG/);
  rejected("broken.svg", enc('<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>'), /well-formed/);
  rejected("nons.svg", enc("<svg><rect/></svg>"), /not an SVG/);
});

test("storage writes privately under server keys, never overwrites and survives a new instance", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "vc-files-"));
  try {
    const store = new LocalFileStorage(root);
    const key = storageKey(randomUUID(), randomUUID());
    await store.put(key, enc("evidence"));
    assert.equal(new TextDecoder().decode(await store.get(key)), "evidence");
    assert.equal((await stat(path.join(root, ...key.split("/")))).mode & 0o777, 0o600);
    assert.equal((await stat(path.join(root, ...key.split("/").slice(0, 2)))).mode & 0o777, 0o700);
    await assert.rejects(store.put(key, enc("replacement")), { code: "EEXIST" });
    assert.equal(new TextDecoder().decode(await new LocalFileStorage(root).get(key)), "evidence", "persists across instances (restart)");
    assert.equal((await readdir(path.join(root, ...key.split("/").slice(0, 2)))).length, 1, "no staged files left behind");
    await store.remove(key);
    assert.equal(await store.exists(key), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("storage refuses traversal keys, symlink escapes and roots inside the application", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "vc-files-"));
  const outside = await mkdtemp(path.join(tmpdir(), "vc-outside-"));
  try {
    const store = new LocalFileStorage(root);
    for (const key of ["../x", "claims/../../etc/passwd", "/etc/passwd", "claims/a/b", "damage-left-side.svg"])
      await assert.rejects(store.get(key), StorageError);
    // A planted symlink for a claim directory must not redirect reads or writes outside the root.
    const claim = randomUUID(), file = randomUUID();
    await mkdir(path.join(root, "claims"), { recursive: true });
    await writeFile(path.join(outside, file), "secret");
    await symlink(outside, path.join(root, "claims", claim));
    await assert.rejects(store.get(storageKey(claim, file)), StorageError);
    await assert.rejects(store.put(storageKey(claim, randomUUID()), enc("x")), StorageError);
    const app = "/srv/app/apps/web";
    assert.throws(() => storageRoot({ FILE_STORAGE_ROOT: app + "/public/uploads" }, app), StorageError);
    assert.throws(() => storageRoot({ FILE_STORAGE_ROOT: "/srv/app/data" }, app), StorageError);
    assert.throws(() => storageRoot({ NODE_ENV: "production" }, app), StorageError);
    assert.equal(storageRoot({ FILE_STORAGE_ROOT: "/var/lib/vericlaim/files" }, app), "/var/lib/vericlaim/files");
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
