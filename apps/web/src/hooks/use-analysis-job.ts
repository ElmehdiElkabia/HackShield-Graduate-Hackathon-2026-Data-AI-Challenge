"use client";
import { useEffect, useState } from "react";
import { pollJob } from "../lib/ai/poll";
import type { Job } from "../lib/ai/types";

export function useAnalysisJob(
  jobId: string | null,
  { interval = 500, deadline = 20000 } = {},
) {
  const [attempt, setAttempt] = useState(0);
  const [seen, setSeen] = useState<Job | null>(null);
  const [failure, setFailure] = useState<{
    id: string;
    attempt: number;
    message: string;
  } | null>(null);
  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    void pollJob(jobId, setSeen, controller.signal, {
      interval,
      deadline,
    }).catch((error) => {
      if (!controller.signal.aborted)
        setFailure({
          id: jobId,
          attempt,
          message:
            error.name === "TimeoutError"
              ? "Polling timed out. Resume to check this job."
              : error.message,
        });
    });
    return () => controller.abort();
  }, [jobId, attempt, interval, deadline]);
  const job = seen?.job_id === jobId ? seen : null;
  return {
    jobId,
    job,
    progress: job?.progress,
    error:
      failure?.id === jobId && failure?.attempt === attempt
        ? failure.message
        : null,
    resume: () => setAttempt((n) => n + 1),
  };
}
