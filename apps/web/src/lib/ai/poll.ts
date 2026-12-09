import type { Job } from "./types.ts";
export async function pollJob(
  id: string,
  onJob: (job: Job) => void,
  signal: AbortSignal,
  { interval = 500, deadline = 20000 } = {},
  fetcher = fetch,
) {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(deadline)]);
  while (true) {
    stop.throwIfAborted();
    const res = await fetcher("/api/claims/jobs/" + encodeURIComponent(id), {
      signal: stop,
      cache: "no-store",
    });
    if (!res.ok) throw new Error("Job lookup returned HTTP " + res.status);
    const job: Job = await res.json();
    stop.throwIfAborted();
    onJob(job);
    if (job.status === "done" || job.status === "failed") return;
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        clearTimeout(timer);
        reject(stop.reason);
      };
      const timer = setTimeout(() => {
        stop.removeEventListener("abort", cancel);
        resolve();
      }, interval);
      stop.addEventListener("abort", cancel, { once: true });
    });
  }
}
