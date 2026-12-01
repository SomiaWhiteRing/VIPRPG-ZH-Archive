import type { AppRuntime } from "../runtime";
import { WORK_REFERENCE_DURATIONS } from "@/lib/work-reference-duration";

type Entry = { id: number; engine: string; language: string; original: number; release: string | null; genre: number | null; duration: string | null };
type Filters = { genre?: string; engine: string; language?: string; isOriginal?: boolean; release?: string; referenceDuration?: string; character?: number; uploader?: number };
type Index = { revision: number; works: Entry[]; genres: Map<string, number>; characters: Set<string>; uploaders: Set<string> };
const indexes = new WeakMap<D1Database, Index>();

export async function buildPublicFilterSnapshot(db: D1Database) {
  const stamp = db.prepare("SELECT revision FROM public_catalog_revision WHERE id=1");
  // D1 batch reads the catalog and its revision from the same transaction.
  const [version, works, genres, characters, uploaders] = await db.batch<Record<string, unknown>>([
    stamp,
    db.prepare(`SELECT id,engine_family AS engine,language,is_original AS original,
      original_release_date AS release,genre_group_id AS genre,json_extract(extra_json,'$.referenceDuration') AS duration
      FROM public_works`),
    db.prepare("SELECT name,group_id FROM work_genres"),
    db.prepare("SELECT DISTINCT wc.character_id AS id,wc.work_id FROM work_characters wc JOIN public_works w ON w.id=wc.work_id"),
    db.prepare(`SELECT wu.user_id AS id,wu.work_id FROM work_uploaders wu JOIN public_works w ON w.id=wu.work_id
      UNION SELECT av.uploader_id,av.work_id FROM archive_versions av JOIN public_works w ON w.id=av.work_id
      WHERE av.status='published' AND av.uploader_id IS NOT NULL`),
  ]);
  return {
    revision: Number(version.results[0].revision), works: works.results as Entry[],
    genres: Object.fromEntries(genres.results.map(row => [String(row.name), Number(row.group_id)])) as Record<string, number>,
    characters: characters.results.map(row => `${row.id}/${row.work_id}`),
    uploaders: uploaders.results.map(row => `${row.id}/${row.work_id}`),
  };
}

export type PublicFilterSnapshot = Awaited<ReturnType<typeof buildPublicFilterSnapshot>>;

export async function publicGameFilterMatches(runtime: AppRuntime, filters: Filters) {
  const db = runtime.db;
  const stamp = db.prepare("SELECT revision FROM public_catalog_revision WHERE id=1");
  const revision = (await stamp.first<{ revision: number }>())!.revision;
  let index = indexes.get(db);
  if (!index || index.revision !== revision) {
    const shared = runtime.env.PUBLIC_READ_MODELS;
    const snapshot = shared ? await shared.getByName("catalog").filterIndex(revision) : await buildPublicFilterSnapshot(db);
    index = { revision: snapshot.revision, works: snapshot.works, genres: new Map(Object.entries(snapshot.genres)),
      characters: new Set(snapshot.characters), uploaders: new Set(snapshot.uploaders) };
    indexes.set(db, index);
  }
  const { genres, characters, uploaders } = index;
  const group = filters.genre ? genres.get(filters.genre) : null;
  return index.works.some(work =>
    (!filters.genre || work.genre === group) &&
    (filters.engine === "all" || work.engine === filters.engine) &&
    (!filters.language || work.language === filters.language) &&
    (filters.isOriginal === undefined || work.original === Number(filters.isOriginal)) &&
    (!filters.release || work.release === filters.release || work.release?.startsWith(filters.release + "-")) &&
    (!filters.referenceDuration || (filters.referenceDuration === "custom"
      ? !!work.duration && !WORK_REFERENCE_DURATIONS.some(value => value === work.duration)
      : work.duration === filters.referenceDuration)) &&
    (!filters.character || characters.has(`${filters.character}/${work.id}`)) &&
    (!filters.uploader || uploaders.has(`${filters.uploader}/${work.id}`))
  );
}
