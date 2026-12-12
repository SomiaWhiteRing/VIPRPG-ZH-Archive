/// <reference types="vite/client" />
declare module "virtual:astro-static" {
  const documents: Record<string, string>;
  export default documents;
}
declare module "virtual:astro-documents" {
  export function renderPage(frame: string, state: unknown): Promise<string>;
  export function renderDocument(request: Request, locals: { data: unknown }): Promise<Response>;
}
declare module "virtual:games-shells" {
  export const shells: Record<string, string>;
}

declare module "virtual:tags-shells" {
  export const shells: Record<string, string>;
}

declare module "virtual:characters-shells" {
  export const shells: Record<string, string[]>;
}

declare module "virtual:creators-shells" {
  export const shells: Record<string, string[]>;
}

declare module "virtual:user-timeline-shells" {
  export const shells: Record<string, string[]>;
}

declare module "virtual:user-comments-shells" {
  export const shells: Record<string, string[]>;
}
