import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import samples from "../../data/synthetic-dataset/claims.json" with { type: "json" };

const origin = new URL(process.env.CLAIMS_TEST_URL);
assert.equal(origin.hostname, "127.0.0.1");
const [phase, stateFile, interruptedId] = process.argv.slice(2);
const cookies = new Map();
async function request(url, init = {}, auth = true) {
  const headers = new Headers(init.headers);
  headers.set("origin", origin.origin);
  if (auth && cookies.size) headers.set("cookie", [...cookies].map(([k, v]) => k + "=" + v).join("; "));
  const response = await fetch(new URL(url, origin), { ...init, headers, redirect: "manual", signal: AbortSignal.timeout(10000) });
  for (const value of response.headers.getSetCookie()) {
    const [pair] = value.split(";");
    const eq = pair.indexOf("=");
    cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
  return response;
}
async function json(url, status = 200, init = {}) {
  const response = await request(url, init);
  assert.equal(response.status, status, url);
  return response.json();
}
const send = (url, body, status) => json(url, status, {
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
  body: JSON.stringify(body),
});
async function until(check) {
  for (let i = 0; i < 100; i++) {
    const result = await check();
    if (result) return result;
    await sleep(300);
  }
  throw Error("The mock operation did not finish.");
}
async function fileDigest(file) {
  assert.equal((await request(file.url, {}, false)).status, 401);
  const result = await request(file.url);
  assert.equal(result.status, 200);
  return createHash("sha256").update(Buffer.from(await result.arrayBuffer())).digest("hex");
}

assert.equal((await json("/api/health/live")).status, "ok");
assert.deepEqual(await json("/api/health/ready"), { status: "ok", database: "ok", storage: "ok" });
const { csrfToken } = await json("/api/auth/csrf");
await request("/api/auth/callback/credentials", {
  method: "POST",
  body: new URLSearchParams({ csrfToken, email: "admin@vericlaim.example", password: process.env.ADMIN_PASSWORD }),
});
assert.equal((await json("/api/auth/session")).user?.email, "admin@vericlaim.example");
assert.equal((await request("/claims")).status, 200);
assert.equal((await json("/api/ai/health")).mode, "mock");
const policies = (await json("/api/policies")).policies;
assert.ok(samples.every(sample => policies.some(policy => policy.policy_id === sample.policy_id)));

if (phase === "create") {
  const dossierFiles = [];
  let target;
  for (const sample of samples) {
    const { claim, sampleFiles } = await send("/api/claims", {
      policy_id: sample.policy_id, incident: sample.incident,
      estimated_amount_eur: sample.estimated_amount_eur, reported_by: sample.reported_by,
      intake: { method: "sample", source_id: sample.claim_id },
      attachment_references: sample.attachments.map(name => name.split("/").at(-1)),
    }, 201);
    const files = (await json("/api/claims/" + claim.id + "/files")).files;
    assert.equal(sampleFiles?.attached, sample.attachments.length);
    assert.equal(files.length, sample.attachments.length);
    for (const file of files) {
      const sampleFile = await readFile(new URL("../../data/sample-claim/" + file.name, import.meta.url));
      assert.equal(file.sha256, createHash("sha256").update(sampleFile).digest("hex"));
      assert.equal(await fileDigest(file), file.sha256);
      dossierFiles.push({ url: file.url, sha256: file.sha256 });
    }
    if (sample.claim_id === "CLM-SYN-002") target = claim.id;
  }
  const base = "/api/claims/" + target;
  const ack = await send(base + "/analyses", {}, 202);
  const job = await until(async () => {
    const value = await json(ack.status_url);
    return ["done", "failed"].includes(value.status) && value;
  });
  assert.equal(job.status, "done");
  assert.equal(job.result.route, "human_review");
  const runId = (await json(base)).runs[0].id;
  assert.equal((await request("/claims/" + target + "/evidence")).status, 200);
  const evidence = await json(base + "/analyses/" + runId);
  assert.equal(evidence.validation.status, "valid");
  assert.equal(evidence.run.provenance, "mock");
  assert.ok(evidence.job.result.evidence_store.evidences.length > 0);
  assert.ok(evidence.files.every(file => file.available));
  const review = base + "/analyses/" + runId + "/review";
  await send(review, { type: "HUMAN" }, 201);
  const task = (await json(review)).tasks[0];
  await send(review + "/outcome", {
    type: "HUMAN", outcome: "KEEP_UNDETERMINED", justification: "Synthetic production smoke review.",
    evidence_ids: [], clause_ids: [], version: task.version,
  }, 200);
  assert.equal((await json(review + "/export?type=HUMAN")).review.status, "COMPLETED");

  const official = (await json("/api/evaluation/datasets")).datasets.find(d => d.key === "official-synthetic");
  const { id: benchmarkId } = await send("/api/evaluation/benchmarks", { dataset_id: official.id }, 202);
  const benchmark = "/api/evaluation/benchmarks/" + benchmarkId;
  const done = await until(async () => {
    const value = await json(benchmark);
    return !["QUEUED", "RUNNING"].includes(value.run.status) && value;
  });
  assert.equal(done.run.status, "COMPLETED");
  assert.equal(done.cases.length, 4);
  const report = await json(benchmark + "/export");
  assert.equal(report.benchmark.provenance, "MOCK");
  assert.ok(report.cases.every(c => c.actual?.produced_by === "web-mock"));
  await writeFile(stateFile, JSON.stringify({ target, runId, review, benchmark, benchmarkId, dossierFiles }), { mode: 0o600 });
  console.log("Production login, policies, four sample dossiers, private files, analysis, evidence, review and benchmark exports passed.");
} else {
  const stored = JSON.parse(await readFile(stateFile, "utf8"));
  assert.equal((await json("/api/claims/" + stored.target)).runs[0].id, stored.runId);
  assert.equal((await json(stored.review)).tasks[0].status, "COMPLETED");
  assert.equal((await json(stored.benchmark)).run.status, "COMPLETED");
  for (const file of stored.dossierFiles) assert.equal(await fileDigest(file), file.sha256);
  const recovered = await json("/api/evaluation/benchmarks/" + interruptedId);
  assert.equal(recovered.run.status, "PARTIAL");
  assert.equal(recovered.run.metrics.counts.succeeded, 1);
  assert.equal(recovered.run.metrics.counts.failed, 1);
  assert.equal(recovered.cases.find(c => c.status === "FAILED").errorCode, "interrupted");
  assert.ok(recovered.cases.find(c => c.status === "SUCCEEDED").analysisRunId);
  console.log(`${phase}: persisted file checksums, claim, analysis, review and benchmark history passed.`);
}
