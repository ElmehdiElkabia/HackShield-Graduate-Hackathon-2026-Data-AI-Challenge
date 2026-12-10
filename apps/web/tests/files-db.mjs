// HTTP checks for evidence storage against a running local server (mock AI engine) with the
// demonstration accounts seeded. Creates new synthetic claims only; never modifies existing records.
import { config } from "dotenv";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import pg from "pg";
import samples from "../../../data/synthetic-dataset/claims.json" with { type: "json" };

config({ path: [".env.local", ".env"], quiet: true });
const origin = process.env.CLAIMS_TEST_URL ?? "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(origin).hostname));
for (const k of ["DEV_HANDLER_PASSWORD", "DEV_ANALYST_PASSWORD"]) assert.ok(process.env[k], k + " missing: seed the demonstration accounts first");
const storageRoot = process.env.FILE_STORAGE_ROOT || path.join(homedir(), ".local", "share", "vericlaim", "files");

async function signIn(email, password) {
  const jar = new Map();
  const keep = (res) => {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  };
  const cookie = () => [...jar].map(([k, v]) => k + "=" + v).join("; ");
  const { csrfToken } = await keep(await fetch(origin + "/api/auth/csrf")).json();
  keep(await fetch(origin + "/api/auth/callback/credentials", { method: "POST", redirect: "manual", headers: { cookie: cookie() }, body: new URLSearchParams({ csrfToken, email, password }) }));
  assert.ok([...jar.keys()].some((k) => k.includes("session-token")), email + " sign-in failed");
  const call = (p, init = {}) => fetch(origin + p, { ...init, headers: { cookie: cookie(), origin, ...init.headers } });
  return call;
}
const handler = await signIn("handler@vericlaim.example", process.env.DEV_HANDLER_PASSWORD);
const analyst = await signIn("analyst@vericlaim.example", process.env.DEV_ANALYST_PASSWORD);
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
test.after(() => db.end());

const enc = (s) => new TextEncoder().encode(s);
const sha = (b) => createHash("sha256").update(b).digest("hex");
const png = (w = 64, h = 48) => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[24] = 8;
  b[25] = 2;
  return new Uint8Array(b);
};
const pdf = enc("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
const text = (s = "Devis " + randomUUID()) => enc(s);

async function newClaim(extra = {}) {
  const res = await handler("/api/claims", {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({ policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-17", type: "collision" }, ...extra }),
  });
  assert.equal(res.status, 201, await res.clone().text());
  return (await res.json()).claim.id;
}
const upload = (who, id, files) => {
  const body = new FormData();
  for (const [name, bytes, type = "application/octet-stream"] of files) body.append("files", new File([bytes], name, { type }));
  return who(`/api/claims/${id}/files`, { method: "POST", body });
};
const list = async (id) => (await handler(`/api/claims/${id}/files`)).json();
const claimUuid = async (ref) => (await db.query('SELECT id FROM "Claim" WHERE reference=$1', [ref])).rows[0].id;
const storedOnDisk = async (ref) => (await readdir(path.join(storageRoot, "claims", await claimUuid(ref))).catch(() => [])).length;
const audits = async (ref, action) =>
  (await db.query('SELECT a.metadata FROM "AuditLog" a JOIN "Claim" c ON c.id=a."claimId" WHERE c.reference=$1 AND a.action=$2', [ref, action])).rows.map((r) => r.metadata);

test("valid uploads are stored privately with verified type, size and SHA-256", async () => {
  const id = await newClaim();
  const photo = png(), quote = text(), doc = pdf;
  // The browser MIME type is ignored: the server identifies content itself.
  const res = await upload(handler, id, [["damage.png", photo, "text/html"], ["quote.txt", quote], ["estimate.pdf", doc]]);
  assert.equal(res.status, 201, await res.clone().text());
  const body = await res.json();
  assert.equal(body.created, 3);
  assert.deepEqual(body.files.map((f) => f.mime), ["image/png", "text/plain", "application/pdf"]);
  assert.deepEqual(body.files.map((f) => f.sha256), [sha(photo), sha(quote), sha(doc)]);
  assert.doesNotMatch(JSON.stringify(body), /claims\/[0-9a-f-]{36}\/[0-9a-f-]{36}|storageKey|\/home\/|\/var\//, "storage keys and paths are never exposed");
  const rows = (await db.query('SELECT "storageKey","fileName","sha256","sizeBytes","status","uploadedById" FROM "ClaimFile" WHERE "claimId"=$1', [await claimUuid(id)])).rows;
  for (const r of rows) {
    assert.match(r.storageKey, /^claims\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/);
    assert.ok(!r.storageKey.includes(r.fileName));
    assert.equal(r.status, "STORED");
    assert.ok(r.uploadedById);
    const onDisk = await readFile(path.join(storageRoot, ...r.storageKey.split("/")));
    assert.equal(sha(onDisk), r.sha256.trim(), "bytes on disk match the recorded SHA-256");
  }
  assert.equal((await audits(id, "file.uploaded")).length, 3);
});

test("a full-size 10 MB file passes the proxy intact", async () => {
  const id = await newClaim();
  const big = new Uint8Array(10 * 1024 * 1024).fill(66);
  const res = await upload(handler, id, [["large.txt", big], ["second.txt", text()]]);
  assert.equal(res.status, 201, await res.clone().text());
  assert.equal((await res.json()).files[0].sha256, sha(big));
});

test("duplicate uploads of the same content return the stored file instead of a copy", async () => {
  const id = await newClaim();
  const bytes = text();
  assert.equal((await upload(handler, id, [["a.txt", bytes]])).status, 201);
  const again = await upload(handler, id, [["a.txt", bytes]]);
  assert.equal(again.status, 200);
  assert.equal((await again.json()).replayed, 1);
  assert.equal((await list(id)).files.length, 1);
  assert.equal(await storedOnDisk(id), 1, "no orphaned staged copy");
});

test("spoofed, unsupported and malicious files are rejected, audited and not stored", async () => {
  const id = await newClaim();
  const cases = [
    ["photo.jpg", png()],
    ["photo.png", pdf],
    ["evil.svg", enc('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ["evil.svg", enc('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')],
    ["xxe.svg", enc('<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>')],
    ["macro.exe", text()],
    ["../../etc/passwd.txt", text()],
    ["big.txt", new Uint8Array(10 * 1024 * 1024 + 1).fill(65)],
  ];
  for (const [name, bytes] of cases) {
    const res = await upload(handler, id, [["ok.txt", text()], [name, bytes]]);
    assert.equal(res.status, 422, name);
    const err = await res.json();
    assert.equal(err.status, "error");
    assert.doesNotMatch(JSON.stringify(err), /\/home|\/var|storage|prisma|at \w+ \(/i);
  }
  assert.equal((await list(id)).files.length, 0, "a request with one bad file stores nothing");
  assert.equal(await storedOnDisk(id), 0, "staged bytes are cleaned up");
  assert.ok((await audits(id, "file.rejected")).length >= 6);
});

test("the six-file limit holds across requests and under concurrent uploads", async () => {
  const id = await newClaim();
  const seven = Array.from({ length: 7 }, (_, i) => [`f${i}.txt`, text()]);
  assert.equal((await upload(handler, id, seven)).status, 422);
  assert.equal((await upload(handler, id, seven.slice(0, 4))).status, 201);
  const over = await upload(handler, id, seven.slice(4, 7));
  assert.equal(over.status, 422);
  assert.equal((await over.json()).error.code, "too_many_files");
  const other = await newClaim();
  const results = await Promise.all(Array.from({ length: 9 }, (_, i) => upload(handler, other, [[`c${i}.txt`, text()]])));
  assert.equal(results.filter((r) => r.status === 201).length, 6);
  assert.ok(results.filter((r) => r.status !== 201).every((r) => r.status === 422));
  assert.equal((await list(other)).files.length, 6);
  assert.equal(await storedOnDisk(other), 6, "rejected concurrent uploads leave no bytes behind");
});

test("downloads are authorized, verified and served with safe headers", async () => {
  const id = await newClaim();
  const photo = png();
  const { files } = await (await upload(handler, id, [["damage.png", photo], ["estimate.pdf", pdf], ["n.txt", text()]])).json();
  const [img, doc, txt] = files;
  const res = await handler(img.url);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.match(res.headers.get("content-security-policy"), /sandbox/);
  assert.match(res.headers.get("cache-control"), /private/);
  assert.match(res.headers.get("content-disposition"), /^inline; filename="damage.png"/);
  assert.equal(sha(new Uint8Array(await res.arrayBuffer())), sha(photo));
  assert.match((await handler(doc.url)).headers.get("content-disposition"), /^attachment/);
  assert.equal((await handler(txt.url)).headers.get("content-type"), "text/plain; charset=utf-8");
  assert.match((await handler(img.url + "?download=1")).headers.get("content-disposition"), /^attachment/);
  await handler(img.url);
  assert.equal((await audits(id, "file.accessed")).filter((m) => m.file_id === img.id).length, 1, "repeated previews are audited once");

  assert.equal((await fetch(origin + img.url)).status, 401, "signed-out users get nothing");
  assert.equal((await analyst(img.url)).status, 404, "users without claim access cannot read the file");
  const other = await newClaim();
  assert.equal((await handler(`/api/claims/${other}/files/${img.id}`)).status, 404, "a file is only reachable through its own claim");
  for (const bad of ["..%2F..%2Fetc%2Fpasswd", "..%5C..%5Cwindows", "%252e%252e%252fx", "not-a-uuid"]) assert.equal((await handler(`/api/claims/${id}/files/${bad}`)).status, 404, bad);
});

test("only authorized users may upload or remove files", async () => {
  const id = await newClaim();
  assert.equal((await upload(analyst, id, [["a.txt", text()]])).status, 403);
  const { files } = await (await upload(handler, id, [["a.txt", text()]])).json();
  assert.equal((await analyst(files[0].url, { method: "DELETE" })).status, 403);
  assert.equal((await handler(files[0].url, { method: "DELETE", headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal((await fetch(origin + files[0].url, { method: "DELETE" })).status, 403, "cross-site requests are refused");
  const removed = await handler(files[0].url, { method: "DELETE" });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).retained, false);
  assert.equal((await handler(files[0].url)).status, 404, "unused bytes are deleted");
  assert.equal((await list(id)).files[0].status, "REMOVED", "the record stays for traceability");
  assert.equal((await audits(id, "file.removed")).length, 1);
});

test("all four official sample dossiers copy their declared files into private storage", async () => {
  for (const s of samples) {
    const names = s.attachments.map((a) => a.split("/").at(-1));
    const id = await newClaim({ policy_id: s.policy_id, incident: s.incident, estimated_amount_eur: s.estimated_amount_eur, reported_by: s.reported_by, intake: { method: "sample", source_id: s.claim_id }, attachment_references: names });
    const files = await list(id);
    assert.deepEqual(files.files.map((f) => f.name), names, s.claim_id);
    assert.ok(files.files.every((f) => f.origin === "SAMPLE" && f.status === "STORED"));
    assert.ok(files.declared.every((d) => d.status === "uploaded"));
    for (const f of files.files) {
      const original = await readFile(new URL("../../../data/sample-claim/" + f.name, import.meta.url));
      assert.equal(f.sha256, sha(original), "stored bytes equal the untouched dataset file");
    }
  }
  // Names outside the sample's allowlist are never read from the server, even if declared.
  const id = await newClaim({ intake: { method: "sample", source_id: "CLM-SYN-004" }, attachment_references: ["repair-estimate.txt", "damage-left-side.svg"] });
  assert.deepEqual((await list(id)).files.map((f) => f.name), ["repair-estimate.txt"]);
});

test("declared attachments without files stay visible as missing", async () => {
  const id = await newClaim({ intake: { method: "import", source_id: "EXT-7" }, attachment_references: ["photo-front.jpg", "quote.txt"] });
  await upload(handler, id, [["quote.txt", text()]]);
  assert.deepEqual((await list(id)).declared, [{ name: "photo-front.jpg", status: "missing" }, { name: "quote.txt", status: "uploaded" }]);
});

async function analyse(id) {
  const res = await handler(`/api/claims/${id}/analyses`, { method: "POST", headers: { "Idempotency-Key": randomUUID() } });
  assert.equal(res.status, 202, await res.clone().text());
  const ack = await res.json();
  for (let i = 0; i < 60; i++) {
    const job = await (await handler(ack.status_url)).json();
    if (job.status === "done" || job.status === "failed") return { ack, job };
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("analysis did not finish");
}

test("analysis sends the stored files in order; re-analysis reuses them without a new upload", async () => {
  const id = await newClaim({ policy_id: "POL-SYN-AUTO-004", incident: { date: "2026-11-28", type: "mechanical_failure" } });
  const photo = png(), quote = text();
  const { files } = await (await upload(handler, id, [["damage.png", photo], ["quote.txt", quote]])).json();
  const first = await analyse(id);
  const second = await analyse(id);
  assert.notEqual(first.ack.job_id, second.ack.job_id);
  const runs = (await db.query('SELECT "fileManifest" FROM "AnalysisRun" WHERE "claimId"=$1 ORDER BY "createdAt"', [await claimUuid(id)])).rows;
  assert.equal(runs.length, 2);
  for (const { fileManifest: m } of runs) {
    assert.deepEqual(m.map((x) => x.file_id), ["f1", "f2"]);
    assert.deepEqual(m.map((x) => x.claim_file_id), files.map((f) => f.id));
    assert.deepEqual(m.map((x) => x.sha256), [sha(photo), sha(quote)]);
  }
  if (first.job.result) assert.deepEqual(first.job.result.inputs.map((x) => [x.file_id, x.filename]), [["f1", "damage.png"], ["f2", "quote.txt"]]);
  // A file used by an analysis keeps its bytes after removal, so the historical result stays inspectable.
  const removed = await (await handler(files[0].url, { method: "DELETE" })).json();
  assert.equal(removed.retained, true);
  assert.equal((await handler(files[0].url)).status, 200);
  const third = await analyse(id);
  const latest = (await db.query('SELECT "fileManifest" FROM "AnalysisRun" WHERE "externalJobId"=$1', [third.ack.job_id])).rows[0].fileManifest;
  assert.deepEqual(latest.map((x) => x.filename), ["quote.txt"], "the next run uses the current dossier");
});
