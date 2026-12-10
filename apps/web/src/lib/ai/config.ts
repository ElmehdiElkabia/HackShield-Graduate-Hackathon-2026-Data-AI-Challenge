import "server-only";
import { z } from "zod";
type Env = Readonly<Record<string, string | undefined>>;
export function configuredMode(env: Env) {
  return env.AI_ENGINE_MODE === "mock" || env.AI_ENGINE_MODE === "live"
    ? env.AI_ENGINE_MODE
    : "unconfigured";
}
// An empty value means unset: Docker Compose passes `VAR: ${VAR:-}` through as "".
const duration = (fallback: number) =>
  z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().positive().max(300000).default(fallback));
export function pollingConfig(env: Env = process.env) {
  return {
    interval: duration(500).parse(env.AI_ENGINE_POLL_INTERVAL_MS),
    deadline: duration(20000).parse(env.AI_ENGINE_POLL_TIMEOUT_MS),
  };
}
export function liveConfig(env: Env = process.env) {
  return {
    url: z.url({ protocol: /^https?$/ }).parse(env.AI_ENGINE_URL),
    token: env.AI_ENGINE_TOKEN,
    submit: duration(5000).parse(env.AI_ENGINE_SUBMIT_TIMEOUT_MS),
    status: duration(3000).parse(env.AI_ENGINE_STATUS_TIMEOUT_MS),
  };
}
