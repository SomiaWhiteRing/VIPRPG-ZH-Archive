import { preserveUiLocale } from "@/lib/i18n/locale";
import { data, redirect, type ActionFunctionArgs, type LoaderFunctionArgs } from "react-router";
import { requireAccountUser } from "@/app/.server/auth/account-user";
import { requireUser } from "@/app/.server/auth/guards";
import { listReportedDirectMessages } from "@/app/.server/db/messages";
import { resolveDirectMessageReport } from "@/app/.server/db/message-reports";
import { parsePageId } from "@/app/.server/http/page-response";
import { runtimeContext } from "@/app/.server/router-context";
import { HttpError } from "@/lib/http";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const id = parsePageId(args.params.reportId ?? "");
  const user = await requireAccountUser(runtime, `/admin/discussions/messages/${id}`);
  const before = new URL(args.request.url).searchParams.get("before");
  try {
    return data({ ...await listReportedDirectMessages(runtime, user, id, before === null ? undefined : parsePageId(before)), locale: runtime.uiLocale }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof HttpError) throw new Response(null, { status: error.status });
    throw error;
  }
}

export async function action(args: ActionFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const auth = await requireUser(runtime, args.request);
  if ("response" in auth) throw auth.response;
  const id = parsePageId(args.params.reportId ?? "");
  const form = await args.request.formData();
  const status = form.get("resolution"), note = String(form.get("note") ?? "").trim();
  if ((status !== "resolved" && status !== "dismissed") || !note || note.length > 1000) throw new Response(null, { status: 400 });
  try { await resolveDirectMessageReport(runtime, auth.user, id, status, note); }
  catch (error) {
    if (error instanceof HttpError) throw new Response(null, { status: error.status });
    throw error;
  }
  const url = new URL(args.request.url);
  const target = preserveUiLocale(new URL(`/admin/discussions/messages/${id}`, url), url);
  return redirect(target.pathname + target.search);
}
