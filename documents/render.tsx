import { renderToReadableStream, renderToStaticMarkup, renderToString } from "react-dom/server";
import { stringify } from "devalue";
import { application, type PageState } from "@/app/documents/application";
import { SectionContext } from "@/app/documents/section";
import { DEFAULT_COLOR_THEME } from "@/lib/account-preferences";

// Only completed, explicitly selected public markup. The request's session,
// page state and response headers are always composed outside the cache.
const sections = new Map<string, string>();
let weight = 0;
function remember(key: string, html: string) {
  if (key.length + html.length > 150_000 || sections.has(key)) return;
  sections.set(key, html);
  weight += key.length + html.length;
  while (weight > 1_500_000 || sections.size > 128) {
    const first = sections.keys().next().value!;
    weight -= first.length + sections.get(first)!.length;
    sections.delete(first);
  }
}

export async function render(frame: string, state: PageState) {
  const { root, ...pageData } = state.loaderData;
  const [path, query] = state.path.split("?");
  // Permissions, privacy and filters have already run. Reuse HTML only if the
  // resulting public data is identical. Never store a viewer or search query.
  const profile = /^\/users\/[1-9]\d*\/(history|favorites|connections|discussions|catalogs|timeline|comments)$/.test(path);
  const share = !state.failure && !state.actionData && root && !root.session && !root.embedded &&
    (profile || path === "/timeline" || path === "/rakuen") &&
    [...new URLSearchParams(query).keys()].every(key => ["lang", "page", "view", "kind", "tag"].includes(key));
  const clock = share && root.serverTime ? Math.floor(root.serverTime / 60_000) : 0;
  if (clock && root) root.serverTime = clock * 60_000;
  const publicKey = share ? stringify([state.path, state.locale, clock, pageData]) : "";
  const cached = publicKey && sections.get(publicKey);
  const index = pageData["characters/page"] as { data: unknown; stamp: string } | undefined;
  const payload = index?.data
    ? { ...state, loaderData: { ...state.loaderData, "characters/page": { ...index, data: null } } }
    : state;
  const fields: Record<string, string> = {
    LANGUAGE: state.locale, THEME: root?.session?.preferences.colorTheme ?? DEFAULT_COLOR_THEME,
    STATE: stringify(payload),
  };
  const compose = () => frame.replace(/__PAGE_(LANGUAGE|THEME|HEAD|CONTENT|STATE)__/g, (_, key) => fields[key]);
  if (cached) {
    [fields.HEAD, fields.CONTENT] = JSON.parse(cached);
    return compose();
  }
  const { element, tags, links } = await application(state);
  const slots: Array<{ key: string; html?: string }> = [];
  const lang = new URLSearchParams(query).get("lang");
  const register = (name: string) => {
    const key = JSON.stringify([state.locale, lang, name]);
    const html = sections.get(key);
    return { index: slots.push({ key, html }) - 1, hit: html !== undefined };
  };
  const tree = <SectionContext.Provider value={register}>{element}</SectionContext.Provider>;
  // Most matched views have already been imported. Keep the streaming
  // renderer for the lazy timeline on a personalized home page.
  let markup: string;
  if (path === "/" && root?.session?.preferences.timelineAsHomepage) {
    const stream = await renderToReadableStream(tree);
    await stream.allReady;
    markup = await new Response(stream).text();
  } else markup = renderToString(tree);
  // Regions are siblings; no HTML supplied by users is parsed for boundaries.
  if (slots.length) markup = markup.replace(
    /<template data-section-start="(\d+)"><\/template>([\s\S]*?)<template data-section-end="\1"><\/template>/g,
    (_, index, output) => {
      const slot = slots[index];
      if (slot.html !== undefined) return slot.html;
      remember(slot.key, output);
      return output;
    });
  const head = renderToStaticMarkup(<>
    {root?.publicDocument && root.analytics && <meta name="viprpg-edge-context" content="" />}
    {tags.map((tag, i) => "title" in tag ? <title key={i}>{String(tag.title)}</title>
      : "href" in tag ? <link key={i} rel="canonical" href={String(tag.href)} />
      : "name" in tag && "content" in tag ? <meta key={i} name={String(tag.name)} content={String(tag.content)} />
      : null)}
    {links.map((link, i) => <link key={i} {...link} />)}
  </>);
  if (publicKey) remember(publicKey, JSON.stringify([head, markup]));
  fields.HEAD = index?.data
    ? head + '<script type="application/json" id="character-index">' +
      JSON.stringify({ stamp: index.stamp, data: index.data }).replaceAll("<", "\\u003c") + '</script>'
    : head;
  fields.CONTENT = markup;
  return compose();
}
