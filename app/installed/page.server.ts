import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export function loader({ context }: LoaderFunctionArgs) {
  return { locale: context.get(runtimeContext).uiLocale };
}
