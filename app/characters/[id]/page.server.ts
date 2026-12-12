import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";
import { loadCharacterDetail } from "./detail.server";

export async function loader(args: LoaderFunctionArgs) {
  return loadCharacterDetail(args.context.get(runtimeContext), routeInput(args).params.id);
}
