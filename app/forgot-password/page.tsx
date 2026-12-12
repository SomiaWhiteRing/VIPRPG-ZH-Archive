import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { translate } from "@/lib/i18n/core";
import { ForgotPasswordForm } from "./form";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: translate(locale, "auth.forgot") }, error, locale);
};

export default function ForgotPasswordPage() {
  return <ForgotPasswordForm {...useLoaderData<typeof loader>()} />;
}
