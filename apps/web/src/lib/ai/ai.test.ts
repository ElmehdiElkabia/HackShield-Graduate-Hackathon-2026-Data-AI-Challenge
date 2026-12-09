import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FastApiClient } from "./live.ts";
import { MockAiClient } from "./mock.ts";
import {
  ackSchema,
  claimSchema,
  parseJob,
  resultSchema,
  validateFiles,
} from "./validation.ts";
import { pollJob } from "./poll.ts";
const claim = {
  claim_id: "CLM-SYN-001",
  policy_id: "POL-SYN-AUTO-001",
  incident: { date: "2026-11-17", type: "collision" },
};
const files = [new File(["x"], "z.svg"), new File(["x"], "a.txt")];
const cfg = {
  url: "http://example.test",
  submit: 30,
  status: 30,
  token: undefined,
};
const doc = readFileSync(
  new URL("../../../../../apps/API_README.md", import.meta.url),
  "utf8",
);
const example = JSON.parse(
  doc
    .split("## 5. The result, field by field")[1]
    .split("```json")[1]
    .split("```")[0],
);
test("published ClaimResult and citation integrity", () => {
  resultSchema.parse(example);
  for (const mutate of [
    (r: typeof example) => {
      r.evidence_store.domain = "other";
    },
    (r: typeof example) => {
      r.evidence_store.evidences.push(r.evidence_store.evidences[0]);
    },
    (r: typeof example) => {
      r.assertions[0].evidence_ids = [];
    },
    (r: typeof example) => {
      r.assertions[0].evidence_ids = ["ev-missing"];
    },
    (r: typeof example) => {
      r.citations.push("ev-absent");
    },
    (r: typeof example) => {
      r.assertions[0].clause_ids = ["C-02"];
    },
    (r: typeof example) => {
      r.inputs[0].evidence_ids = r.inputs[1].evidence_ids;
    },
    (r: typeof example) => {
      r.fraud_score = 2;
    },
  ]) {
    const copy = structuredClone(example);
    mutate(copy);
    assert.equal(resultSchema.safeParse(copy).success, false);
  }
});
test("claim fields and upload limits", () => {
  claimSchema.parse(claim);
  assert.throws(() =>
    claimSchema.parse({ ...claim, incident: { date: "2026-02-30" } }),
  );
  validateFiles(files);
  for (const invalid of [
    [new File([], "x.exe")],
    Array(7).fill(files[0]),
    [new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.png")],
  ])
    assert.throws(() => validateFiles(invalid));
});
test("submission sends ordered repeated files and accepts only matching acknowledgements", async () => {
  const live = new FastApiClient(cfg, async (url, opts) => {
    assert.equal(new URL(String(url)).pathname, "/claims");
    const form = opts?.body as FormData;
    assert.deepEqual(JSON.parse(String(form.get("claim"))), claim);
    assert.deepEqual(
      form.getAll("files").map((f) => (f as File).name),
      ["z.svg", "a.txt"],
    );
    assert.equal(new Headers(opts?.headers).has("content-type"), false);
    return Response.json(
      {
        claim_id: claim.claim_id,
        job_id: "j",
        status: "queued",
        created_at: new Date().toISOString(),
        status_url: "/claims/jobs/j",
      },
      { status: 202 },
    );
  });
  assert.equal((await live.submitClaim(claim, files)).job_id, "j");
  assert.throws(() => ackSchema.parse({}));
});
test("mock contract cases, progress and terminal states", async () => {
  for (const [i, risk] of ["low", "unknown", "high", "low"].entries()) {
    let now = 0;
    const mock = new MockAiClient(() => now);
    const ack = await mock.submitClaim(
      {
        ...claim,
        claim_id: "CLM-SYN-00" + (i + 1),
        policy_id: "POL-SYN-AUTO-00" + (i + 1),
      },
      files,
    );
    assert.equal((await mock.getJob(ack.job_id)).status, "queued");
    now = 500;
    assert.equal((await mock.getJob(ack.job_id)).status, "running");
    now = 1000;
    const job = await mock.getJob(ack.job_id);
    assert.equal(job.result?.fraud_risk, risk);
    assert.equal(
      job.result?.route,
      ["automatic", "human_review", "fraud_review", "automatic"][i],
    );
    assert.equal(
      job.result?.decision,
      ["covered", "undetermined", "undetermined", "not_covered"][i],
    );
    assert.throws(() => parseJob({ ...job, claim_id: "other" }, ack.job_id));
  }
  let now = 0;
  const mock = new MockAiClient(() => now, true);
  const ack = await mock.submitClaim(claim, []);
  now = 1000;
  assert.equal((await mock.getJob(ack.job_id)).status, "failed");
});
test("HTTP failures, missing jobs, timeout and no submission replay", async () => {
  let calls = 0;
  const down = new FastApiClient(cfg, async () => {
    calls++;
    throw new TypeError();
  });
  await assert.rejects(down.submitClaim(claim, files), { status: 503 });
  assert.equal(calls, 1);
  const missing = new FastApiClient(cfg, async () =>
    Response.json(
      { status: "error", error: { code: "job_not_found", message: "Expired" } },
      { status: 404 },
    ),
  );
  await assert.rejects(missing.getJob("j"), {
    status: 404,
    code: "job_not_found",
  });
  const slow = new FastApiClient(
    cfg,
    async (_, opts) =>
      new Promise((_, reject) => {
        const timer = setTimeout(reject, 200);
        opts?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject();
        });
      }),
  );
  await assert.rejects(slow.getJob("j"), { status: 503 });
});
test("poll sequentially until terminal or deadline", async () => {
  let calls = 0;
  await pollJob(
    "j",
    () => {},
    new AbortController().signal,
    { interval: 1, deadline: 500 },
    async () => {
      calls++;
      return Response.json({ status: calls === 2 ? "done" : "running" });
    },
  );
  assert.equal(calls, 2);
  const keep = setTimeout(() => {}, 100);
  try {
    await assert.rejects(
      pollJob(
        "j",
        () => {},
        new AbortController().signal,
        { interval: 50, deadline: 5 },
        async () => Response.json({ status: "running" }),
      ),
      { name: "TimeoutError" },
    );
  } finally {
    clearTimeout(keep);
  }
});
