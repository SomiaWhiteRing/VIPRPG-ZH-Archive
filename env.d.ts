/// <reference types="vite/client" />
declare module "virtual:react-router/server-build" {
  const build: import("react-router").ServerBuild;
  export = build;
}

declare module "virtual:games-shells" {
  export const shells: Record<string, string>;
}

declare module "virtual:tags-shells" {
  export const shells: Record<string, string>;
}

declare module "virtual:characters-shells" {
  export const shells: Record<string, [string, string]>;
}

declare module "virtual:creators-shells" {
  export const shells: Record<string, [string, string]>;
}

declare module "virtual:user-timeline-shells" {
  export const shells: Record<string, [string, string]>;
}

declare module "virtual:user-comments-shells" {
  export const shells: Record<string, [string, string]>;
}
