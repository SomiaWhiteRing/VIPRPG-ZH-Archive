export function encodeDocumentShellName(name: string): string {
  // React Router enqueues a JSON string containing the serialized route data.
  // Encode the name in both layers, then escape characters unsafe in script HTML.
  return JSON.stringify(JSON.stringify(name)).slice(1, -1)
    .replace(/[<>&\u2028\u2029]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
