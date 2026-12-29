// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/cli/tauri.js", () => ({}));
vi.mock("vite", () => ({
  loadEnv: (mode) => ({
    VITE_CLOUD_BASE_URL: "https://" + mode + ".example.test",
    VITE_UNRELATED_SETTING: "keep out of the native build",
  }),
}));

const originalArgv = process.argv;
afterEach(() => {
  process.argv = originalArgv;
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([
  ["dev", undefined, "https://development.example.test"],
  ["dev", "http://127.0.0.1:8000", "http://127.0.0.1:8000"],
  ["dev", "", ""],
  ["build", undefined, undefined],
])("runs tauri %s with the expected cloud URL for %s", async (command, override, expected) => {
  process.argv = [process.execPath, "tauri.mjs", command];
  vi.stubEnv("VITE_CLOUD_BASE_URL", override);
  vi.stubEnv("VITE_UNRELATED_SETTING", undefined);
  await import("./tauri.mjs");
  expect(process.env.VITE_CLOUD_BASE_URL).toBe(expected);
  expect(process.env.VITE_UNRELATED_SETTING).toBeUndefined();
});
