import { useLoaderData, type MetaFunction } from "react-router";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { Button, buttonVariants } from "@/app/components/ui/button";
import { FormField } from "@/app/components/ui/form-field";
import { Input } from "@/app/components/ui/input";
import { PageHeader } from "@/app/components/ui/page-header";
import { Pane } from "@/app/components/ui/pane";
import { RedirectFeedback } from "@/app/components/ui/redirect-feedback";
import { RedirectForm } from "@/app/components/ui/redirect-form";
import { SelectField } from "@/app/components/ui/select";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [translate(locale, "admin.works.space"), translate(locale, "admin.characterIndex.console")] }, error, locale);
};

type Data = Awaited<ReturnType<typeof loader>>;
type Space = Data["spaces"][number];
type Server = Data["servers"][number];

function ServerForm({ server }: { server?: Server }) {
  const t = useMessages();
  const id = `netplay-server-${server?.id ?? "new"}`;
  return <RedirectForm action="/api/admin/netplay-spaces" className="grid gap-3" preserveLanguage>
    <input type="hidden" name="kind" value="server" />
    {server ? <input type="hidden" name="server_id" value={server.id} /> : null}
    <FormField controlId={`${id}-name`} label={t("admin.characterList.name")}>
      <Input id={`${id}-name`} name="name" defaultValue={server?.name} required maxLength={80} />
    </FormField>
    <FormField controlId={`${id}-origin`} label={t("admin.netplay.endpoint")}>
      <Input id={`${id}-origin`} name="origin" type="url" defaultValue={server?.origin} required maxLength={2048} />
    </FormField>
    <div><Button type="submit">{server ? t("core.action.save") : t("admin.netplay.create")}</Button></div>
  </RedirectForm>;
}

function SpaceForm({ space, servers }: { space?: Space; servers: Server[] }) {
  const t = useMessages();
  const id = `netplay-space-${space?.id ?? "new"}`;
  const legacy = !space?.server_id && space?.external_endpoint;
  return <RedirectForm action="/api/admin/netplay-spaces" className="grid gap-3" preserveLanguage>
    {space ? <input type="hidden" name="space_id" value={space.id} /> : null}
    <FormField controlId={`${id}-name`} label={t("admin.characterList.name")}>
      <Input id={`${id}-name`} name="name" defaultValue={space?.name} required maxLength={80} />
    </FormField>
    <FormField controlId={`${id}-server`} label={t("admin.netplay.hosting")}>
      <SelectField id={`${id}-server`} name="server_id"
        defaultValue={String(space?.server_id ?? (legacy ? "legacy" : "cloudflare"))}
        options={[{ value: "cloudflare", label: "Cloudflare" },
          ...servers.map(server => ({ value: String(server.id), label: server.name })),
          ...(legacy ? [{ value: "legacy", label: legacy }] : [])]} />
    </FormField>
    <div><Button type="submit">{space ? t("core.action.save") : t("admin.netplay.create")}</Button></div>
  </RedirectForm>;
}

export default function NetplaySpacesPage() {
  const t = useMessages();
  const { spaces, servers, canReadMatches } = useLoaderData<typeof loader>();
  return <main className="grid gap-4">
    <PageHeader compact title={t("admin.works.space")} actions={canReadMatches ? (
      <Link className={buttonVariants({ variant: "outline" })} to="/admin/netplay-spaces/matches">{t("admin.netplay.matches")}</Link>
    ) : null} />
    <RedirectFeedback />
    <div className="grid items-start gap-4 md:grid-cols-2">
      <Pane heading={t("admin.netplay.createSpace")}><SpaceForm servers={servers} /></Pane>
      <Pane heading={t("admin.netplay.servers")}>
        <ServerForm />
        {servers.map(server => <details key={server.id} className="admin-details mt-4 border-t border-border pt-3">
          <summary>
            <span className="font-semibold">{server.name}</span>
            <span className="mt-0.5 block break-all text-xs text-muted">{server.origin}</span>
          </summary>
          <div className="mt-4"><ServerForm server={server} /></div>
        </details>)}
      </Pane>
    </div>
    {spaces.map((space) => <details key={space.id} className="admin-panel admin-details">
      <summary>
        <span className="font-semibold">{space.name}</span>
        <span className="mt-0.5 block text-xs text-muted">{servers.find(server => server.id === space.server_id)?.name ?? space.external_endpoint ?? "Cloudflare"}</span>
      </summary>
      <div className="mt-4"><SpaceForm space={space} servers={servers} /></div>
    </details>)}
  </main>;
}
