import type { ShouldRevalidateFunction } from "react-router";
import { gyokuroStatsPath } from "@/lib/archive/netplay-ingress";

export function rootSearchParams(pathname: string, search: string) {
  const params = new URLSearchParams(search);
  if (pathname === "/me/permissions") params.delete("role");
  if (pathname === gyokuroStatsPath) {
    params.delete("from");
    params.delete("to");
    params.delete("version");
  }
  return params;
}

// The role parameter selects an already-loaded panel, without changing server data.
export const shouldRevalidatePermissionPanel: ShouldRevalidateFunction = ({
  currentUrl, nextUrl, formMethod, defaultShouldRevalidate,
}) => {
  if (!formMethod && currentUrl.pathname === "/me/permissions" && nextUrl.pathname === currentUrl.pathname
    && currentUrl.search !== nextUrl.search) {
    const current = rootSearchParams(currentUrl.pathname, currentUrl.search);
    const next = rootSearchParams(nextUrl.pathname, nextUrl.search);
    current.sort();
    next.sort();
    if (current.toString() === next.toString()) return false;
  }
  return defaultShouldRevalidate;
};

export const shouldRevalidateRoot: ShouldRevalidateFunction = args => {
  const { currentUrl, nextUrl, formMethod } = args;
  // Read-only filters change the leaf's result, not the viewer. A locale
  // change, explicit refresh or mutation still reloads the root session.
  if ((!formMethod || formMethod.toUpperCase() === "GET") &&
      currentUrl.pathname === nextUrl.pathname && currentUrl.search !== nextUrl.search &&
      currentUrl.searchParams.get("lang") === nextUrl.searchParams.get("lang") &&
      /^\/(?:games|tags|search|characters|creators|discussions|(?:characters|creators)\/\d+\/works|users\/\d+\/(?:history|favorites|catalogs|connections|timeline|comments|discussions))$/.test(nextUrl.pathname))
    return false;
  if (!formMethod && currentUrl.pathname === gyokuroStatsPath && nextUrl.pathname === gyokuroStatsPath
    && currentUrl.search !== nextUrl.search) {
    const current = rootSearchParams(currentUrl.pathname, currentUrl.search);
    const next = rootSearchParams(nextUrl.pathname, nextUrl.search);
    current.sort();
    next.sort();
    if (current.toString() === next.toString()) return false;
  }
  return shouldRevalidatePermissionPanel(args);
};
