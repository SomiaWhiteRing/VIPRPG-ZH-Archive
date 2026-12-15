import { translate } from "./i18n/core";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";

export const FORUM_PAGE_SIZE = 30;
export const FORUM_POST_PAGE_SIZE = 20;
export const FORUM_COMMENT_PAGE_SIZE = 10;
export const FORUM_PREVIEW_SIZE = 5;
export const FORUM_TAG_LIMIT = 5;
export const FORUM_TAG_LENGTH = 16;
export const FORUM_TITLE_LENGTH = 160;
export const FORUM_BODY_LENGTH = 30000;
export const FORUM_POST_BODY_LENGTH = 5000;
export const FORUM_IMAGE_COUNT = 10;
export const FORUM_COMMENT_LENGTH = 2000;
export const FORUM_QUERY_LENGTH = 200;
export const FORUM_WRITES_PER_MINUTE = 10;
export const FORUM_IMAGE_BYTES = 2 * 1024 * 1024;
export type ForumImage = {
  offset: number;
  id: string;
  url: string;
  thumb: string;
  width: number;
  height: number;
  size: number;
  format: string;
};
export const FORUM_RESERVED_TAGS = [
  "精品",
  "已锁定",
  "已隐藏",
  "已删除",
  "已停用",
];
export const FORUM_REPORT_REASONS = [
  "垃圾广告",
  "人身攻击或骚扰",
  "隐私或人身安全",
  "违法内容",
  "其他",
] as const;

export const reportReasonKeys = {
  "垃圾广告": "forum.reason.spam",
  "人身攻击或骚扰": "forum.reason.harassment",
  "隐私或人身安全": "forum.reason.privacy",
  "违法内容": "forum.reason.illegal",
  "其他": "forum.reason.other",
} as const satisfies Record<(typeof FORUM_REPORT_REASONS)[number], string>;

export type ForumState = "published" | "hidden" | "deleted";
export type ForumTarget = { kind: "topic" | "post" | "comment"; id: number };
export type ForumAction =
  | "hide"
  | "restore"
  | "lock"
  | "unlock"
  | "sage"
  | "unsage"
  | "feature"
  | "unfeature"
  | "pin"
  | "unpin"
  | "tags";
export type ForumTag = {
  id: number;
  name: string;
  state: "active" | "disabled" | "hidden";
  count: number;
  revision: string;
};
export type ForumAuthor = {
  id: number;
  name: string;
  avatar: string | null;
  profile: boolean;
};
export type ForumCapabilities = {
  edit: boolean;
  delete: boolean;
  reply: boolean;
  like: boolean;
  report: boolean;
  moderate: boolean;
  feature: boolean;
  sage: boolean;
};
export type ForumTopic = {
  id: number;
  title: string;
  author: ForumAuthor;
  tags: ForumTag[];
  state: ForumState;
  locked: boolean;
  saged: boolean;
  featured: boolean;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  activeAt: string;
  replies: number;
  lastAuthor: ForumAuthor | null;
  revision: string;
  capabilities: ForumCapabilities;
};
export type ForumContent = {
  id: number;
  kind: "post" | "comment";
  topicId: number;
  postId: number;
  postNumber: number;
  author: ForumAuthor | null;
  body: string | null;
  images: ForumImage[];
  state: ForumState | "unavailable";
  createdAt: string;
  editedAt: string | null;
  revision: string;
  likes: number;
  liked: boolean;
  replyTo: { id: number; author: ForumAuthor | null } | null;
  capabilities: ForumCapabilities;
};
export type ForumEditContent = {
  body: string;
  images: ForumImage[];
  topic: ForumTopic;
};
export type ForumPage<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};
export type ForumHistorySnapshot = Record<string, unknown> & {
  authorName?: string;
  createdAt?: string;
  title?: string;
  body?: string;
  tags?: { name: string }[];
  images?: { id: string; offset: number }[];
};
export type ForumHistoryEntry = {
  id: number;
  operation: "edit" | "delete";
  actor: { id: number | null; name: string };
  createdAt: string;
  before: ForumHistorySnapshot | null;
  after: ForumHistorySnapshot | null;
};
export type ForumHistory = ForumPage<ForumHistoryEntry> & {
  target: ForumTarget;
  topicId: number;
  state: ForumState;
  images: ForumImage[];
  current: { title: string | null; authorName: string; createdAt: string; body: string; images: ForumImage[] } | null;
};

export function forumHistoryHref(target: ForumTarget): string {
  return forumHref("/discussions", { historyKind: target.kind, historyId: target.id });
}
export type ForumFloor = ForumContent & {
  commentPreview: ForumContent[];
  comments: ForumPage<ForumContent>;
  commentsAvailable: boolean;
};
export type ForumDetail = {
  topic: ForumTopic;
  posts: ForumPage<ForumFloor>;
  onlyAuthor: boolean;
  floor: number | null;
  comment: number | null;
};
export type ForumSearchHit = {
  content: ForumContent;
  topic: ForumTopic;
  snippet: string;
  score: number;
};
export type ForumViewer = {
  id: number;
  name: string;
  avatar: string | null;
  use: boolean;
  moderate: boolean;
  feature: boolean;
  sage: boolean;
  tags: boolean;
  elements: boolean;
} | null;

export function forumPage(value: unknown): number {
  const text = String(value ?? "1");
  return /^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text))
    ? Number(text)
    : 1;
}
export function normalizeForumTag(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ");
}
export function forumTagKey(value: string): string {
  return normalizeForumTag(value).toLowerCase();
}
export function forumTagError(value: string, locale: UiLocale = DEFAULT_UI_LOCALE): string | null {
  const name = normalizeForumTag(value);
  if (
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.replace(/\u200d/gu, "")) ||
    /[[\]]/u.test(name)
  )
    return translate(locale, "forum.tags.invalidChars");
  const length = Array.from(
    new Intl.Segmenter("zh", { granularity: "grapheme" }).segment(name),
  ).length;
  if (length < 1) return translate(locale, "forum.tags.required");
  if (length > FORUM_TAG_LENGTH)
    return translate(locale, "forum.tags.tooLong", { count: FORUM_TAG_LENGTH });
  if (
    /^[\p{P}\p{Z}\s]+$/u.test(name) ||
    FORUM_RESERVED_TAGS.includes(forumTagKey(name))
  )
    return translate(locale, "forum.tags.invalidName");
  return null;
}
export function forumTargetHref(
  target: ForumTarget,
  topicId: number,
  postNumber?: number,
): string {
  if (target.kind === "topic") return `/discussions/${target.id}`;
  return target.kind === "comment"
    ? `/discussions/${topicId}/comments/${target.id}`
    : `/discussions/${topicId}/posts/${postNumber}`;
}
export function forumParams(
  values: Record<
    string,
    string | number | undefined | null | readonly (string | number)[]
  >,
): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (
      value == null ||
      value === "" ||
      ((key === "page" || key === "commentPage") && Number(value) === 1)
    )
      continue;
    for (const item of Array.isArray(value) ? value : [value])
      params.append(key, String(item));
  }
  return params;
}
export function forumHref(
  path: string,
  values: Parameters<typeof forumParams>[0],
): string {
  const query = forumParams(values).toString();
  return path + (query ? `?${query}` : "");
}

export function forumListReturn(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    !/^\/discussions(?:\?|$)/.test(value) ||
    // eslint-disable-next-line no-control-regex -- Reject controls in untrusted return URLs.
    /[\\\u0000-\u001f\u007f]/.test(value)
  )
    return undefined;
  const url = new URL(value, "https://forum.invalid");
  if (url.origin !== "https://forum.invalid" || url.pathname !== "/discussions")
    return undefined;
  const tags = [...new Set(url.searchParams.getAll("tag"))];
  if (
    tags.length > 5 ||
    tags.some(
      (tag) => !/^[1-9]\d*$/.test(tag) || !Number.isSafeInteger(Number(tag)),
    )
  )
    return undefined;
  return forumHref("/discussions", {
    view: url.searchParams.get("view") === "featured" ? "featured" : null,
    tag: tags.sort((a, b) => Number(a) - Number(b)),
    page: forumPage(url.searchParams.get("page")),
  });
}
