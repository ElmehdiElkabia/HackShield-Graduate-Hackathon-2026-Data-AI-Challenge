export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.VERICLAIM_RECOVER_ON_START !== "true") return;
  // The Compose deployment has one writer. Its predecessor has stopped before this process starts.
  const [{ recoverBenchmarks }, { recoverStressTests }] = await Promise.all([
    import("./lib/evaluation/runner"),
    import("./lib/evaluation/stress"),
  ]);
  await recoverBenchmarks(true);
  await recoverStressTests(true);
}
