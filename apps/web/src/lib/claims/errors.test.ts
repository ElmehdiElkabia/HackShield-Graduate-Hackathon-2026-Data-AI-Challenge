import assert from "node:assert/strict";
import { test } from "node:test";
import { ClaimError, errorResponse, forbidden, isDatabaseUnavailable } from "./errors.ts";

/** Error shaped like what Prisma 7 + @prisma/adapter-pg throws when PostgreSQL is unreachable (verified locally). */
const prismaError = (name: string, code?: string, message = "Can't reach database server at db.internal:5432 (postgresql://app:s3cret@db.internal/vericlaim)") =>
  Object.assign(new Error(message), { name, code });

test("an unreachable database maps to 503 database_unavailable without details", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    for (const e of [prismaError("PrismaClientKnownRequestError", "P1001"), prismaError("PrismaClientKnownRequestError", "P2024"), prismaError("PrismaClientInitializationError")]) {
      assert.ok(isDatabaseUnavailable(e));
      const res = errorResponse(e);
      assert.equal(res.status, 503);
      const text = await res.text();
      assert.equal(JSON.parse(text).error.code, "database_unavailable");
      assert.doesNotMatch(text, /s3cret|postgresql:|db\.internal|5432|Prisma|stack/i);
    }
  } finally {
    console.error = quiet;
  }
});

test("other unexpected errors stay a generic 500 and are never reported as an outage", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    // The original Task 11.1 failure: a stale client rejecting a new relation.
    const e = prismaError("PrismaClientValidationError", undefined, "Unknown field `reviewTasks` for select statement on model `AnalysisRun`.");
    assert.equal(isDatabaseUnavailable(e), false);
    const res = errorResponse(e);
    assert.equal(res.status, 500);
    const text = await res.text();
    assert.equal(JSON.parse(text).error.code, "internal_error");
    assert.doesNotMatch(text, /reviewTasks|AnalysisRun|Prisma/);
    assert.equal(errorResponse(prismaError("PrismaClientKnownRequestError", "P2002")).status, 500);
    assert.equal(isDatabaseUnavailable("P1001"), false);
  } finally {
    console.error = quiet;
  }
});

test("expected failures keep their status and code", async () => {
  assert.equal(errorResponse(forbidden()).status, 403);
  const r = errorResponse(new ClaimError(404, "claim_not_found", "Claim not found."));
  assert.equal(r.status, 404);
  assert.equal((await r.json()).error.code, "claim_not_found");
});
