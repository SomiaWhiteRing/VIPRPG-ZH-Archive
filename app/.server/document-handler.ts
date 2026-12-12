import type { AppRuntime } from "./runtime";

// Leave the loader graph out of the startup path for API calls, downloads,
// prerendered pages and public document hits.
export async function applicationDocument(runtime: AppRuntime) {
  const { renderApplication } = await import("./application.server");
  return renderApplication(runtime);
}
