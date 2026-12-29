// Rust reads the managed origin at compile time, before Vite starts the WebView.
if (process.argv[2] === "dev" && process.env.VITE_CLOUD_BASE_URL === undefined) {
  const { loadEnv } = await import("vite");
  const { VITE_CLOUD_BASE_URL } = loadEnv("development", process.cwd(), "VITE_CLOUD_BASE_URL");
  if (VITE_CLOUD_BASE_URL) process.env.VITE_CLOUD_BASE_URL = VITE_CLOUD_BASE_URL;
}

await import("@tauri-apps/cli/tauri.js");
