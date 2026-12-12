export function encodeDocumentShellName(name: string): string {
  // The slot is inside a JSON string in a non-executable script element.
  return JSON.stringify(name).slice(1, -1).replaceAll("<", "\\u003c");
}
