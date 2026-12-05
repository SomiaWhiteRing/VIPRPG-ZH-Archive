import { cardColumnsSql, publicLibraryPage, type LibraryRow } from "./game-library";
import type { AppRuntime } from "../runtime";
import { WORK_REFERENCE_DURATIONS } from "@/lib/work-reference-duration";

type Entry = LibraryRow & { title_order: number; original: number; genre: number | null; duration: string | null };
type Filters = { tag?: string; tagSource: "all" | "public" | "user"; genre?: string; engine: string; language?: string; isOriginal?: boolean; release?: string; referenceDuration?: string; character?: number; uploader?: number };
type Index = { revision: string; authors: Map<number, { displayName: string; roleKey: string }[]>; tags: Set<string>; works: Entry[]; genres: Map<string, number>; characters: Set<string>; uploaders: Set<string> };
const indexes = new WeakMap<D1Database, Index>();

const revisionSql = `SELECT c.revision || '/' || d.library_revision AS revision
  FROM public_catalog_revision c,public_document_revision d WHERE c.id=1 AND d.id=1`;
// SQLite's NOCASE on tag columns folds ASCII only.
const tagKey = (name: string) => name.replace(/[A-Z]/g, c => c.toLowerCase());

export async function buildPublicFilterSnapshot(db: D1Database) {
  const stamp = db.prepare(revisionSql);
  // D1 batch reads the catalog and its revision from the same transaction.
  const [version, works, genres, characters, uploaders, authors, tags] = await db.batch<Record<string, unknown>>([
    stamp,
    db.prepare(`SELECT ${cardColumnsSql(false)},w.is_original AS original,w.genre_group_id AS genre,
      json_extract(w.extra_json,'$.referenceDuration') AS duration,
      ROW_NUMBER() OVER (ORDER BY COALESCE(w.chinese_title,w.original_title),w.id DESC) AS title_order,
      (SELECT url FROM work_external_links WHERE work_id=w.id AND link_type='download_page' ORDER BY id LIMIT 1) AS external_download_url
      FROM public_works w LEFT JOIN archive_versions av ON av.work_id=w.id AND av.status='published' AND av.is_current=1 ORDER BY w.id DESC`),
    db.prepare("SELECT name,group_id FROM work_genres"),
    db.prepare("SELECT DISTINCT wc.character_id AS id,wc.work_id FROM work_characters wc JOIN public_works w ON w.id=wc.work_id"),
    db.prepare(`SELECT wu.user_id AS id,wu.work_id FROM work_uploaders wu JOIN public_works w ON w.id=wu.work_id
      UNION SELECT av.uploader_id,av.work_id FROM archive_versions av JOIN public_works w ON w.id=av.work_id
      WHERE av.status='published' AND av.uploader_id IS NOT NULL`),
    db.prepare(`SELECT ws.work_id,ws.display_name FROM work_staff ws JOIN creators c ON c.id=ws.creator_id
      JOIN public_works w ON w.id=ws.work_id WHERE ws.role_key='author' ORDER BY ws.work_id,ws.sort_order,c.name`),
    db.prepare(`SELECT t.work_id,t.tag_name AS name,'public' AS source FROM work_tags t JOIN public_works w ON w.id=t.work_id
      UNION ALL SELECT t.work_id,t.name,'user' FROM counted_user_tags t JOIN public_works w ON w.id=t.work_id`),
  ]);
  return {
    authors: authors.results as { work_id: number; display_name: string }[],
    tags: tags.results.map(r => `${r.source}/${r.work_id}/${tagKey(String(r.name))}`),
    revision: String(version.results[0].revision), works: works.results as Entry[],
    genres: Object.fromEntries(genres.results.map(row => [String(row.name), Number(row.group_id)])) as Record<string, number>,
    characters: characters.results.map(row => `${row.id}/${row.work_id}`),
    uploaders: uploaders.results.map(row => `${row.id}/${row.work_id}`),
  };
}

export type PublicFilterSnapshot = Awaited<ReturnType<typeof buildPublicFilterSnapshot>>;

export async function readPublicLibraryPage(runtime: AppRuntime, filters: Filters, sort: string, page: number, limit: number) {
  const db = runtime.db;
  const stamp = db.prepare(revisionSql);
  const revision = (await stamp.first<{ revision: string }>())!.revision;
  let index = indexes.get(db);
  if (!index || index.revision !== revision) {
    const shared = runtime.env.PUBLIC_READ_MODELS;
    const snapshot = shared ? await shared.getByName("catalog").filterIndex(revision) : await buildPublicFilterSnapshot(db);
    const authors = new Map<number, { displayName: string; roleKey: string }[]>();
    for (const { work_id, display_name } of snapshot.authors) {
      const people = authors.get(work_id) ?? [];
      people.push({ displayName: display_name, roleKey: "author" });
      authors.set(work_id, people);
    }
    index = { authors, tags: new Set(snapshot.tags), revision: snapshot.revision, works: snapshot.works, genres: new Map(Object.entries(snapshot.genres)),
      characters: new Set(snapshot.characters), uploaders: new Set(snapshot.uploaders) };
    indexes.set(db, index);
  }
  const { genres, characters, uploaders, tags } = index;
  const group = filters.genre ? genres.get(filters.genre) : null;
  const tag = filters.tag && tagKey(filters.tag);
  const matches = index.works.filter(work =>
    (!tag || ((filters.tagSource !== "user" && tags.has(`public/${work.id}/${tag}`)) ||
      (filters.tagSource !== "public" && tags.has(`user/${work.id}/${tag}`)))) &&
    (!filters.genre || work.genre === group) &&
    (filters.engine === "all" || work.engine_family === filters.engine) &&
    (!filters.language || work.language === filters.language) &&
    (filters.isOriginal === undefined || work.original === Number(filters.isOriginal)) &&
    (!filters.release || work.original_release_date === filters.release || work.original_release_date?.startsWith(filters.release + "-")) &&
    (!filters.referenceDuration || (filters.referenceDuration === "custom"
      ? !!work.duration && !WORK_REFERENCE_DURATIONS.some(value => value === work.duration)
      : work.duration === filters.referenceDuration)) &&
    (!filters.character || characters.has(`${filters.character}/${work.id}`)) &&
    (!filters.uploader || uploaders.has(`${filters.uploader}/${work.id}`))
  );
  if (matches.length > 1 && sort === "title") matches.sort((a, b) => a.title_order - b.title_order);
  if (matches.length > 1 && sort === "release") matches.sort((a, b) =>
    a.original_release_date === b.original_release_date ? b.id - a.id :
      a.original_release_date === null || (b.original_release_date !== null && a.original_release_date < b.original_release_date) ? 1 : -1);
  return { total: matches.length, works: await publicLibraryPage(runtime, matches, index.authors, sort, (page - 1) * limit, limit) };
}
