import type { AppRuntime } from "../runtime";

export type DocumentShell = { before: string; after: string };
const shells = new Map<string, DocumentShell>();

export async function readDocumentShell(runtime: AppRuntime, key: string) {
  const local = shells.get(key);
  if (local) return { shell: local, source: "MEMORY" };
  const object = await runtime.bucket.get(key).catch(() => null);
  if (object && object.customMetadata?.build === import.meta.env.VITE_DOCUMENT_BUILD) {
    const shell = await object.json<DocumentShell>();
    shells.set(key, shell);
    return { shell, source: "R2" };
  }
  await object?.body.cancel();
  return { shell: undefined, source: "MISS" };
}

export function storeDocumentShell(runtime: AppRuntime, key: string, shell: DocumentShell) {
  shells.set(key, shell);
  runtime.execution.waitUntil(runtime.bucket.put(key, JSON.stringify(shell),
    { customMetadata: { build: import.meta.env.VITE_DOCUMENT_BUILD } })
    .catch(error => console.error("Document shell store failed", error)));
}
