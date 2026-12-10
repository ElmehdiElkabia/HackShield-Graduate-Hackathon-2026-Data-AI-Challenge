// make eval: runs one benchmark of the official synthetic dataset through the running application
// and its live engine, exactly like Evaluation -> Benchmark runs -> Run benchmark, then prints the
// stored result. Each run is a new, persisted benchmark: earlier runs are never changed.
// It refuses to run unless the application is in live mode with a reachable engine, so a mock
// result can never be reported as AI performance.
// Runs in the "samples" container (Node.js, on the Compose network); see scripts/ops/stack.sh.
const origin = process.env.VERICLAIM_URL ?? "http://localhost:3000";
const email = process.env.ADMIN_EMAIL ?? "admin@vericlaim.example";
const password = process.env.ADMIN_PASSWORD;
const datasetKey = process.env.DATASET || "official-synthetic";
if (!password) throw new Error("ADMIN_PASSWORD is empty in the root .env (run make setup).");
if (!["localhost", "127.0.0.1", "web"].includes(new URL(origin).hostname)) throw new Error("Refusing a non-local server: " + origin);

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
async function call(path, init = {}) {
  const res = await fetch(origin + path, { ...init, headers: { cookie: cookie(), origin, "content-type": "application/json", ...init.headers } });
  const body = await res.json().catch(() => null);
  return { res, body };
}
async function json(path, what, init) {
  const { res, body } = await call(path, init);
  if (!res.ok) throw new Error(`${what} failed (${res.status}): ${body?.error?.message ?? "no details"}`);
  return body;
}

const { csrfToken } = await keep(await fetch(origin + "/api/auth/csrf")).json();
keep(await fetch(origin + "/api/auth/callback/credentials", { method: "POST", redirect: "manual", headers: { cookie: cookie() }, body: new URLSearchParams({ csrfToken, email, password }) }));
if (![...jar.keys()].some((k) => k.includes("session-token"))) throw new Error(`Sign-in failed for ${email}. Check ADMIN_EMAIL and ADMIN_PASSWORD in .env.`);

const { body: ai } = await call("/api/ai/health");
if (ai?.mode !== "live" || !ai.available) {
  console.error(`The application is in ${ai?.mode ?? "an unknown"} mode and the engine is ${ai?.status ?? "unknown"}.`);
  console.error("make eval measures the real engine only: start it with make up, check make health, then retry.");
  process.exit(1);
}

const datasets = (await json("/api/evaluation/datasets", "Listing datasets")).datasets;
const dataset = datasets.find((d) => d.key === datasetKey);
if (!dataset) throw new Error(`Unknown dataset ${datasetKey}. Available: ${datasets.map((d) => d.key).join(", ")}`);
const { id } = await json("/api/evaluation/benchmarks", "Starting the benchmark", { method: "POST", body: JSON.stringify({ dataset_id: dataset.id }) });
console.log(`Benchmark ${id} started on "${dataset.name}" (live engine).`);

const deadline = Date.now() + 15 * 60_000;
let run;
do {
  await new Promise((r) => setTimeout(r, 1000));
  run = (await json(`/api/evaluation/benchmarks/${id}`, "Reading the benchmark")).run;
} while (["QUEUED", "RUNNING"].includes(run.status) && Date.now() < deadline);
const report = await json(`/api/evaluation/benchmarks/${id}/export`, "Exporting the benchmark");
const b = report.benchmark;

const pad = (s, n) => String(s ?? "-").padEnd(n);
console.log("\n" + pad("Case", 22) + pad("Expected", 34) + pad("Actual", 34) + "Result");
for (const c of report.cases) {
  const expected = `${c.expected?.coverage_decision} / ${c.expected?.route}`;
  const actual = c.actual ? `${c.actual.decision} / ${c.actual.route}` : `failed: ${c.error?.code ?? c.status}`;
  console.log(pad(c.case_id, 22) + pad(expected, 34) + pad(actual, 34) + (c.pass ? "pass" : "MISMATCH"));
}
const passed = report.cases.filter((c) => c.pass).length;
console.log(`\n${passed} of ${report.cases.length} cases pass (decision, route, fraud risk and required clauses).`);
console.log(`Status ${b.status}; engine mode ${b.engine_mode}; provenance ${b.provenance}${b.provenance === "UNKNOWN" ? " (the engine does not report a model version)" : ""}; ${b.duration_ms ?? "?"} ms.`);
console.log(`Stored as a new run: ${process.env.PUBLIC_URL || origin}/evaluation?run=${id} (Reports gives JSON and CSV).`);
if (report.notice) console.log(report.notice);
process.exit(b.status === "COMPLETED" && b.engine_mode === "live" && passed === report.cases.length ? 0 : 1);
