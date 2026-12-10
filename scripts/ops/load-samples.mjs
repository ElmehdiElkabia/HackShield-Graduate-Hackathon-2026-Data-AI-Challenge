// Loads the four official synthetic sample dossiers through the running application's public API,
// exactly like "New Claim -> Load Sample Dossier": create the claim, store its bundled files, run the
// analysis, then print the result next to the expected outcome. Synthetic data only.
// Idempotent: a rerun reuses the same claims and does not analyse them again.
// Usage: make samples (Docker), or bash scripts/ops/load-samples.sh on the host (prompts for the password).
import { readFile } from "node:fs/promises";

const origin = process.env.VERICLAIM_URL ?? "http://localhost:3000";
const email = process.env.ADMIN_EMAIL ?? "admin@vericlaim.example";
const password = process.env.ADMIN_PASSWORD || process.env.DEV_ADMIN_PASSWORD;
const host = new URL(origin).hostname;
// In the Compose "samples" service, a disabled or password-less start skips cleanly instead of failing start-up.
if (process.env.VERICLAIM_AUTO_SEED === "false") {
  console.log("VERICLAIM_AUTO_SEED=false: sample dossiers skipped.");
  process.exit(0);
}
if (!password && host === "web") {
  console.log("No ADMIN_PASSWORD or DEV_ADMIN_PASSWORD: sample dossiers skipped.");
  process.exit(0);
}
if (!password) throw new Error("ADMIN_PASSWORD or DEV_ADMIN_PASSWORD is required (run scripts/ops/load-samples.sh).");
// "web" is the application container on the Compose network (samples service).
if (!["localhost", "127.0.0.1", "web"].includes(host)) throw new Error("Refusing to load samples into a non-local server: " + origin);

const data = new URL("../../data/synthetic-dataset/", import.meta.url);
const samples = JSON.parse(await readFile(new URL("claims.json", data), "utf8"));
const expected = JSON.parse(await readFile(new URL("expected-results.json", data), "utf8"));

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
const call = (p, init = {}) => fetch(origin + p, { ...init, headers: { cookie: cookie(), origin, ...init.headers } });
async function json(res, what) {
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${what} failed (${res.status}): ${body?.error?.message ?? "no details"}`);
  return body;
}

// Sign in (Auth.js credentials flow).
const { csrfToken } = await keep(await fetch(origin + "/api/auth/csrf")).json();
keep(await fetch(origin + "/api/auth/callback/credentials", { method: "POST", redirect: "manual", headers: { cookie: cookie() }, body: new URLSearchParams({ csrfToken, email, password }) }));
if (![...jar.keys()].some((k) => k.includes("session-token"))) throw new Error(`Sign-in failed for ${email}. Check the password (and ADMIN_EMAIL).`);
console.log(`Signed in as ${email} on ${origin}\n`);

// Without a reachable engine every analysis would fail, so check first and say how to fix it.
const ai = await json(await call("/api/ai/health"), "Checking the AI engine");
if (!ai.available) {
  console.log(
    ai.mode === "live"
      ? "The AI engine is not running (AI_ENGINE_MODE=live). Start it with:\n  make up\n(it loads the samples once the engine is healthy), or load them later with:\n  make samples"
      : `The AI engine is ${ai.status} (mode ${ai.mode}). Sample dossiers skipped.`,
  );
  process.exit(0);
}
console.log(`AI engine: ${ai.mode}, ${ai.status}\n`);

const rows = [];
for (const s of samples) {
  const created = await json(
    await call("/api/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": "load-samples-" + s.claim_id },
      body: JSON.stringify({
        policy_id: s.policy_id,
        incident: s.incident,
        estimated_amount_eur: s.estimated_amount_eur,
        reported_by: s.reported_by,
        intake: { method: "sample", source_id: s.claim_id },
        attachment_references: s.attachments.map((a) => a.split("/").at(-1)),
      }),
    }),
    `Creating ${s.claim_id}`,
  );
  const id = created.claim.id;
  const files = created.replayed ? "existing" : created.sampleFiles?.error ? "ERROR: " + created.sampleFiles.error : `${created.sampleFiles?.attached ?? 0} stored`;
  let detail = await json(await call("/api/claims/" + encodeURIComponent(id)), `Reading ${id}`);
  const poll = async (statusUrl) => {
    for (let i = 0; i < 240; i++) {
      const job = await json(await call(statusUrl), `Polling ${id}`);
      if (job.status === "done" || job.status === "failed") break;
      await new Promise((r) => setTimeout(r, 500));
    }
    detail = await json(await call("/api/claims/" + encodeURIComponent(id)), `Reading ${id}`);
  };
  const active = detail.runs?.find((r) => (r.status === "queued" || r.status === "running") && r.jobId);
  // Attempts that ended before reaching the engine (not running, or queue full) created no job.
  const neverSent = (r) => r.status === "failed" && !r.jobId && (r.errorCode === "engine_unreachable" || r.errorCode === "engine_busy");
  if (!detail.runs?.length || detail.runs.every(neverSent)) {
    const ack = await json(await call(`/api/claims/${encodeURIComponent(id)}/analyses`, { method: "POST", headers: { "Idempotency-Key": "load-samples-run-" + s.claim_id } }), `Analysing ${id}`);
    await poll(ack.status_url);
  } else if (active) {
    // An earlier start was interrupted while its job was still running: follow that job to the
    // end. Nothing is submitted again.
    await poll("/api/claims/jobs/" + encodeURIComponent(active.jobId));
  }
  const run = detail.runs?.[0];
  const view = run ? await json(await call(`/api/claims/${encodeURIComponent(id)}/analyses/${run.id}`), `Reading run of ${id}`).catch(() => null) : null;
  const r = view?.result ?? view?.job?.result ?? null;
  const exp = expected.find((e) => e.claim_id === s.claim_id);
  rows.push({
    sample: s.claim_id,
    claim: id,
    files,
    run: run?.status ?? "none",
    decision: r ? `${r.decision}${r.decision === exp.coverage_decision ? "" : " (expected " + exp.coverage_decision + ")"}` : "—",
    route: r ? `${r.route}${r.route === exp.route ? "" : " (expected " + exp.route + ")"}` : "—",
    engine: r?.produced_by ?? "—",
  });
}
console.table(rows);
console.log(`\nOpen ${host === "web" ? "the app" : origin} at /claims to see them. Results from the mock engine (produced_by "web-mock") are fixtures, not AI accuracy.`);
