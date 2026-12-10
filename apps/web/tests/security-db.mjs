// Security regression checks (Task 14) against a running local server with the mock AI engine:
// access control on every API route, CSRF, path traversal, active content in uploads, private
// storage, injection and error disclosure. Creates new synthetic claims only.
import { config } from "dotenv";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

config({ path: [".env.local", ".env"], quiet: true });
const origin = process.env.CLAIMS_TEST_URL ?? "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(origin).hostname));
assert.ok(process.env.DEV_ADMIN_PASSWORD, "DEV_ADMIN_PASSWORD missing: seed the administrator first (npm run seed:dev-users)");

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
  const call = (p, init = {}) => fetch(origin + p, { redirect: "manual", ...init, headers: { cookie: cookie(), origin, ...init.headers } });
  call.json = (p, method, body, extra = {}) => call(p, { method, headers: { "content-type": "application/json", ...extra }, body: JSON.stringify(body) });
  call.signedIn = [...jar.keys()].some((k) => k.includes("session-token"));
  return call;
}
const admin = await signIn("admin@vericlaim.example", process.env.DEV_ADMIN_PASSWORD);
const anon = (p, init = {}) => fetch(origin + p, { redirect: "manual", ...init, headers: { origin, ...init.headers } });
const UUID = "00000000-0000-4000-8000-000000000000";

/** Response bodies must never carry stack traces, SQL, file paths or secrets. */
function assertNoLeak(text, where) {
  assert.doesNotMatch(text, /\bat [\w.<>]+ \(|node_modules|\/home\/|\/var\/lib\/|prisma\.|PrismaClient|SELECT |postgres(ql)?:\/\/|AUTH_SECRET|DATABASE_URL|passwordHash|storageKey/i, where);
}

async function newClaim(extra = {}) {
  const res = await admin.json(
    "/api/claims",
    "POST",
    { policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-10", type: "collision", description: "Security probe claim." }, estimated_amount_eur: 1200, ...extra },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(res.status, 201, await res.clone().text());
  return (await res.json()).claim.id;
}
const upload = (id, name, body, type) => {
  const form = new FormData();
  form.append("files", new File([body], name, { type }));
  return admin(`/api/claims/${encodeURIComponent(id)}/files`, { method: "POST", body: form });
};

test("wrong credentials are rejected and create no session", async () => {
  assert.ok(admin.signedIn);
  const bad = await signIn("admin@vericlaim.example", "definitely-not-the-password");
  assert.equal(bad.signedIn, false);
  const unknown = await signIn("nobody@vericlaim.example", "whatever-password-123");
  assert.equal(unknown.signedIn, false);
});

test("every data route refuses anonymous requests", async () => {
  const c = `/api/claims/CLM-2026-000001`;
  const run = `${c}/analyses/${UUID}`;
  const routes = [
    "/api/admin/users", "/api/ai/health", "/api/claims", c, `${c}/analyses`, run, `${run}/review`, `${run}/review/annotations`,
    `${run}/review/assertions`, `${run}/review/export`, `${run}/review/letter`, `${run}/review/letter/export`, `${c}/files`, `${c}/files/${UUID}`, `${c}/history`,
    `${c}/reviews`, `/api/claims/jobs/${UUID}`, "/api/dashboard/stats", "/api/evaluation/agreement", "/api/evaluation/benchmarks", `/api/evaluation/benchmarks/${UUID}`,
    `/api/evaluation/benchmarks/${UUID}/export`, `/api/evaluation/benchmarks/${UUID}/example-decision?case=CLM-SYN-001`, "/api/evaluation/datasets",
    "/api/evaluation/stress-tests", "/api/policies", "/api/workspace",
  ];
  for (const r of routes) {
    const res = await anon(r);
    // 405: the route has no GET handler, so nothing can be read either.
    assert.ok([401, 405].includes(res.status), `GET ${r} → ${res.status}`);
    assertNoLeak(await res.text(), r);
  }
  const writes = [
    ["POST", "/api/claims"], ["PATCH", `/api/admin/users/${UUID}`], ["PATCH", c], ["POST", `${c}/archive`], ["POST", `${c}/analyses`], ["POST", `${c}/files`], ["DELETE", `${c}/files/${UUID}`],
    ["POST", `${run}/review`], ["POST", `${run}/review/outcome`], ["POST", `${run}/review/reopen`], ["PUT", `${run}/review/letter`], ["POST", "/api/evaluation/benchmarks"],
    ["POST", "/api/evaluation/stress-tests"], ["POST", "/api/evaluation/datasets"],
  ];
  for (const [method, r] of writes) {
    const res = await anon(r, { method, headers: { "content-type": "application/json" }, body: "{}" });
    assert.ok([401, 403, 405].includes(res.status), `${method} ${r} → ${res.status}`);
  }
  // Public probes reveal nothing sensitive.
  for (const r of ["/api/health/live", "/api/health/ready", "/api/db/health"]) {
    const res = await anon(r);
    assertNoLeak(await res.text(), r);
  }
});

test("state-changing requests from another origin are refused (CSRF)", async () => {
  const body = JSON.stringify({ policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-10", type: "collision" } });
  const evil = await admin("/api/claims", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json", "Idempotency-Key": randomUUID() }, body });
  assert.equal(evil.status, 403);
  const noOrigin = await admin("/api/claims", { method: "POST", headers: { origin: "", "sec-fetch-site": "cross-site", "content-type": "application/json", "Idempotency-Key": randomUUID() }, body });
  assert.equal(noOrigin.status, 403);
  const form = await admin("/api/evaluation/benchmarks", { method: "POST", headers: { origin: "null", "content-type": "text/plain" }, body: "{}" });
  assert.equal(form.status, 403);
});

test("path traversal and malformed identifiers fail closed without leaking details", async () => {
  const id = await newClaim();
  const probes = [
    `/api/claims/${encodeURIComponent("../../etc/passwd")}`,
    `/api/claims/${encodeURIComponent(id)}/files/${encodeURIComponent("../../../etc/passwd")}`,
    `/api/claims/${encodeURIComponent(id)}/files/..%2F..%2F..%2Fetc%2Fpasswd`,
    `/api/claims/${encodeURIComponent(id)}/analyses/not-a-uuid`,
    `/api/claims/${encodeURIComponent(id)}/analyses/${UUID}/review`,
    `/api/evaluation/benchmarks/${encodeURIComponent("../../x")}`,
    `/api/claims/jobs/${encodeURIComponent("../x")}`,
  ];
  for (const p of probes) {
    const res = await admin(p);
    assert.ok([400, 404, 422].includes(res.status), `${p} → ${res.status}`);
    assertNoLeak(await res.text(), p);
  }
  // Attachment references are names, never paths.
  const res = await admin.json(
    "/api/claims",
    "POST",
    { policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-10", type: "collision" }, attachment_references: ["../../etc/passwd"] },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(res.status, 422);
  const sample = await admin.json(
    "/api/claims",
    "POST",
    { policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-10", type: "collision" }, intake: { method: "sample", source_id: "../../etc" }, attachment_references: ["passwd"] },
    { "Idempotency-Key": randomUUID() },
  );
  assert.ok([201, 422].includes(sample.status));
  if (sample.status === 201) assert.equal((await sample.json()).sampleFiles?.attached ?? 0, 0, "unknown sample dossier attaches nothing");
});

test("active content in uploads is rejected; stored files are served sandboxed", async () => {
  const id = await newClaim();
  const svg = (inner, attrs = "") => `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"${attrs}>${inner}</svg>`;
  const hostile = [
    ["script.svg", svg("<script>alert(1)</script>"), "image/svg+xml"],
    ["onload.svg", svg("<rect width='1' height='1'/>", ' onload="alert(1)"'), "image/svg+xml"],
    ["link.svg", svg('<a href="javascript:alert(1)"><rect width="1" height="1"/></a>'), "image/svg+xml"],
    ["remote.svg", svg('<image href="https://evil.example/x.png" width="1" height="1"/>'), "image/svg+xml"],
    ["xxe.svg", `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>${svg("<text>&x;</text>")}`, "image/svg+xml"],
    ["fake.png", "<html><script>alert(1)</script></html>", "image/png"],
    ["page.html", "<html><body>hi</body></html>", "text/html"],
    ["active.pdf", "%PDF-1.4\n1 0 obj << /Type /Catalog /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF", "application/pdf"],
    ["../../escape.txt", "path in name", "text/plain"],
  ];
  for (const [name, body, type] of hostile) {
    const res = await upload(id, name, body, type);
    if (name === "../../escape.txt") {
      // A path in the original name is either refused or reduced to a plain display name.
      if (res.status === 201) for (const f of (await res.json()).files) assert.doesNotMatch(f.filename ?? f.name ?? "", /\.\.|\//);
      else assert.equal(res.status, 422);
      continue;
    }
    assert.equal(res.status, 422, `${name} should be rejected (${res.status}): ${await res.clone().text()}`);
    assertNoLeak(await res.text(), name);
  }
  // A clean SVG is stored and served with a sandboxing CSP, nosniff and no public URL.
  const ok = await upload(id, "clean.svg", svg('<rect width="10" height="10" fill="#00008f"/>'), "image/svg+xml");
  assert.equal(ok.status, 201, await ok.clone().text());
  const listed = await (await admin(`/api/claims/${encodeURIComponent(id)}/files`)).json();
  const file = (listed.files ?? listed.items ?? []).find((f) => /clean\.svg$/.test(f.filename ?? f.name));
  assert.ok(file, "clean.svg listed");
  assertNoLeak(JSON.stringify(listed), "file list");
  const fileId = file.id ?? file.file_id;
  const res = await admin(`/api/claims/${encodeURIComponent(id)}/files/${fileId}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy") ?? "", /sandbox/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await anon(`/api/claims/${encodeURIComponent(id)}/files/${fileId}`)).status, 401);
  // Storage is not reachable as static content.
  for (const p of [`/claims/${UUID}/${fileId}`, `/files/claims/${UUID}/${fileId}`, "/sample/../../.env", "/.env", "/.env.local", "/_next/../.env"]) {
    const r = await anon(p);
    assert.ok(r.status === 404 || r.status === 307 || r.status === 308, `${p} → ${r.status}`);
    assert.doesNotMatch(await r.text(), /DATABASE_URL|AUTH_SECRET|PASSWORD=/);
  }
});

test("search and filters treat injection payloads as plain text", async () => {
  for (const q of ["' OR 1=1 --", "\"; DROP TABLE \"Claim\"; --", "%' UNION SELECT 1 --", "<script>alert(1)</script>"]) {
    const res = await admin("/api/claims?q=" + encodeURIComponent(q));
    assert.equal(res.status, 200, q);
    const body = await res.json();
    assert.equal(body.items.length, 0, `${q} matched claims`);
  }
  assert.equal((await admin("/api/claims?status=' OR 1=1")).status, 422);
  assert.equal((await admin("/api/claims?pageSize=100000")).status, 422);
});

test("stored text is returned as data and exports escape markup", async () => {
  const xss = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
  const id = await newClaim({ incident: { date: "2026-11-10", type: "collision", description: xss } });
  const detail = await (await admin(`/api/claims/${encodeURIComponent(id)}`)).json();
  assert.equal(detail.claim.incident.description, xss, "kept verbatim as data (React escapes it when rendering)");
  // Malformed bodies give a structured error, not a stack trace.
  for (const body of ["{", "null", "[]", '{"policy_id": 5}', "x".repeat(10)]) {
    const res = await admin("/api/claims", { method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": randomUUID() }, body });
    assert.ok(res.status >= 400 && res.status < 500, `${body.slice(0, 10)} → ${res.status}`);
    assertNoLeak(await res.text(), "malformed body");
  }
  const big = await admin("/api/evaluation/datasets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pad: "x".repeat(300 * 1024) }) });
  assert.equal(big.status, 413);
});

test("workspace pages cannot be framed by other sites and do not advertise the framework", async () => {
  for (const p of ["/login", "/dashboard", "/claims", "/review"]) {
    const res = await admin(p);
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.match(csp, /frame-ancestors 'self'/, p);
    assert.match(csp, /object-src 'none'/, p);
    assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN", p);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", p);
    assert.equal(res.headers.get("x-powered-by"), null, p);
    await res.body?.cancel();
  }
  // File downloads keep their own sandboxing policy rather than the page policy.
  const files = await admin("/api/claims/CLM-2026-000001/files/" + UUID);
  assert.doesNotMatch(files.headers.get("content-security-policy") ?? "", /frame-ancestors 'self'/);
});
