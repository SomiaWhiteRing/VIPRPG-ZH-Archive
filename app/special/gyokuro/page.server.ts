import { data, type LoaderFunctionArgs } from "react-router";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { readGyokuroStats } from "@/app/.server/db/gyokuro-stats";
import { runtimeContext } from "@/app/.server/router-context";
import { getUserAvatarSrc } from "@/lib/user-profile";
import { gyokuroRulesets, mainGyokuroRuleset } from "./model";

const DAY = 86_400_000;

const SITE_UTC_OFFSET = 8 * 60 * 60 * 1000;

function parseDay(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return null;
  const utc = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== value) return null;
  return { value, milliseconds: utc.getTime() - SITE_UTC_OFFSET };
}

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const user = await getCurrentUser(runtime);
  const params = new URL(args.request.url).searchParams;
  const version = params.get("version");
  const ruleset = gyokuroRulesets.find(ruleset => ruleset === version) ?? mainGyokuroRuleset;
  let from = parseDay(params.get("from"));
  let to = parseDay(params.get("to"));
  if (from && to && from.milliseconds > to.milliseconds) [from, to] = [to, from];
  return data({
    ruleset, filter: { from: from?.value ?? "", to: to?.value ?? "" },
    viewer: user ? { displayName: user.displayName, avatarSrc: getUserAvatarSrc(user.avatarBlobSha256) } : null,
    ...await readGyokuroStats(runtime, user?.id ?? null, from?.milliseconds ?? 0, to ? to.milliseconds + DAY : null, ruleset),
  }, { headers: {"Cache-Control":"private, no-store"} });
}
