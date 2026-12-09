import "server-only";
import { configuredMode } from "./config.ts";
import { MockAiClient } from "./mock.ts";
import { FastApiClient } from "./live.ts";
import { AiError } from "./errors.ts";
const runtime = globalThis as typeof globalThis & {
  vericlaimMock?: MockAiClient;
};
export function getAiClient() {
  const mode = configuredMode(process.env);
  if (mode === "live") return new FastApiClient();
  if (mode === "mock")
    return (runtime.vericlaimMock ??= new MockAiClient(
      Date.now,
      process.env.AI_ENGINE_MOCK_SCENARIO === "processing_failure",
    ));
  throw new AiError("unavailable", "Set AI_ENGINE_MODE.", false, 503);
}
