import { data, type LoaderFunctionArgs } from "react-router";
import { runtimeContext } from "@/app/.server/router-context";
import { prepareSeaActor } from "@/app/.server/sea/identity";
import { seaRoom } from "@/app/.server/sea/service";
import { HttpError } from "@/lib/http";

export async function loader({ context }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext);
  let cookie: string | undefined;
  try { cookie = (await prepareSeaActor(runtime)).cookie; }
  catch (error) { if (!(error instanceof HttpError) || error.status !== 401) throw error; }
  return data({ ...await seaRoom(runtime).textSnapshot(), locale: runtime.uiLocale }, { headers: cookie ? { "Set-Cookie": cookie } : undefined });
}
