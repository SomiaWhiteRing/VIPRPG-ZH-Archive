import { readCreatorsPage } from "@/app/.server/creators-page";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  return readCreatorsPage(args.context.get(runtimeContext), routeInput(args).searchParams);
}
