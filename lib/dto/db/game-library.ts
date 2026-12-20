import type { CreatorLink } from "@/lib/creator-links";
import type {
  CharacterCreditSelection,
  CharacterPortrait,
  CharacterPortraitChoice,
} from "@/lib/character-names";
import type { CreatorSelection } from "@/lib/creator-names";
import type { ArchiveUser } from "@/lib/dto/db/user-access";
import type { WorkDistribution } from "@/lib/dto/db/work-distribution";
import type { StaffCredit } from "@/lib/staff-credits";
import type { WorkMoreInfo } from "@/lib/work-more-info";
import type { FavoriteDetails } from "@/lib/user-tags";
import type { WorkVisibility, WorkVisibilityInput } from "@/lib/work-visibility";

export type GameTag = { name: string; namespace: string };

export type GameCharacter = {
  id: number;
  primaryName: string;
  originalName: string;
  displayName: string;
  portrait: CharacterPortrait | null;
  portraitChoice: CharacterPortraitChoice | null;
  roleKey: string;
  spoilerLevel: number;
  sortOrder: number | null;
  notes: string | null;
};

export type GameCreatorCredit = {
  id: number;
  name: string;
  displayName: string;
  links: CreatorLink[];
  roleKey: string;
  roleLabel: string | null;
  notes: string | null;
};

export type GameMediaAsset = {
  blobSha256: string;
  role: "cover" | "preview";
  title: string | null;
  altText: string | null;
  sortOrder: number | null;
};

export type GameExternalLink = {
  id: number;
  label: string;
  url: string;
  linkType: string;
};

export type GameArchiveVersionDetail = {
  manifestSha256: string;
  sourceUrl: string | null;
  embeddedPlayerSizeBytes: number;
  usesSharedPlayer: boolean;
  webPlayFileCount: number;
  webPlaySizeBytes: number;
  id: number;
  language: string;
  isCurrent: boolean;
  totalFiles: number;
  totalSizeBytes: number;
  estimatedR2GetCount: number;
  publishedAt: string | null;
  uploaderId: number | null;
  uploaderName: string | null;
  uploaderAvatarBlobSha256: string | null;
};

export type GameWorkRelation = {
  id: number;
  direction: "from";
  relationType: string;
  workId: number;
  title: string;
  originalTitle: string;
  chineseTitle: string | null;
  originalReleaseDate: string | null;
  engineFamily: string;
  language: string;
  viceVersa: boolean;
  createdByUserId: number | null;
  coverBlobSha256?: string | null;
};

export type GameTranslationRelation = {
  id: number;
  role: "original" | "translation";
  workId: number;
  title: string;
  originalTitle: string;
  chineseTitle: string | null;
  originalReleaseDate: string | null;
  engineFamily: string;
  language: string;
  createdByUserId: number | null;
  coverBlobSha256?: string | null;
};

export type GameWorkSummary = {
  embeddedPlayerSizeBytes: number;
  id: number;
  originalTitle: string;
  chineseTitle: string | null;
  description: string | null;
  genre: string | null;
  originalReleaseDate: string | null;
  originalReleasePrecision: string;
  engineFamily: string;
  isOriginal: boolean;
  isTranslation: boolean;
  language: string;
  status: string;
  coverBlobSha256: string | null;
  currentArchiveVersionId: number | null;
  currentArchiveManifest: string | null;
  externalDownloadUrl: string | null;
  archiveVersionCount: number;
  totalSizeBytes: number;
  downloadSizeBytes: number | null;
  latestPublishedAt: string | null;
  viewCount: number;
  playerCount: number;
  commentCount: number;
  favoriteCount: number;
  tags: GameTag[];
  characters: GameCharacter[];
  creators: GameCreatorCredit[];
  distribution: WorkDistribution;
};

export type GameWorkDetail = GameWorkSummary & WorkVisibility & {
  referenceDuration: string | null;
  usesUnsupportedManiac: boolean;
  maintainers: { id: number; displayName: string; avatarBlobSha256: string | null }[];
  moreInfo: WorkMoreInfo[];
  aliases: string[];
  creators: GameCreatorCredit[];
  media: GameMediaAsset[];
  externalLinks: GameExternalLink[];
  archiveVersions: GameArchiveVersionDetail[];
  relations: GameWorkRelation[];
  translations: GameTranslationRelation[];
  parallelTranslations: GameTranslationRelation[];
};

export type AdminWorkEdit = WorkVisibility & {
  referenceDuration: string | null;
  hasUsableDistribution: boolean;
  usesUnsupportedManiac: boolean;
  moreInfo: WorkMoreInfo[];
  id: number;
  originalTitle: string;
  chineseTitle: string | null;
  description: string | null;
  genre: string | null;
  originalReleaseDate: string | null;
  originalReleasePrecision: string;
  engineFamily: string;
  isOriginal: boolean;
  isTranslation: boolean;
  language: string;
  status: "processing" | "published" | "deleted";
  aliases: string[];
  creators: GameCreatorCredit[];
  tags: string[];
  characters: CharacterCreditSelection[];
  characterCredits: GameCharacter[];
  media: GameMediaAsset[];
  outgoingRelations: GameWorkRelation[];
  translations: GameTranslationRelation[];
  parallelTranslations: GameTranslationRelation[];
  externalLinks: GameExternalLink[];
  currentArchive: {
    id: number;
    netplayService: boolean | null;
    sourceName: string;
    sourceFileCount: number;
    sourceSizeBytes: number;
    publishedAt: string | null;
    sourceUrl: string | null;
    usesSharedPlayer: boolean;
  } | null;
};

export type GameSearchItem = Pick<GameWorkSummary,
  "id" | "originalTitle" | "chineseTitle" | "originalReleaseDate" |
  "engineFamily" | "language" | "coverBlobSha256" | "description"
> & {
  authors: string;
  character: string | null;
  tags: string[];
  stats: Pick<GameWorkSummary, "viewCount" | "playerCount" | "commentCount" | "favoriteCount"> | null;
};

export type GameCardSummary = Pick<GameWorkSummary,
  "id" | "originalTitle" | "chineseTitle" | "originalReleaseDate" |
  "engineFamily" | "language" | "coverBlobSha256" | "distribution" |
  "totalSizeBytes" | "embeddedPlayerSizeBytes" | "downloadSizeBytes" |
  "viewCount" | "playerCount" | "commentCount" | "favoriteCount"
>;

export type GameLibrarySummary = GameCardSummary & Pick<GameWorkSummary,
  "genre" | "currentArchiveVersionId" | "currentArchiveManifest" | "externalDownloadUrl"
> & {
  creators: Pick<GameCreatorCredit, "displayName" | "roleKey">[];
};

export type AdminArchiveVersionEdit = {
  id: number;
  netplayService: boolean | null;
  workId: number;
  workTitle: string;
  language: string;
  isCurrent: boolean;
  status: "processing" | "published" | "hidden";
  totalFiles: number;
  totalSizeBytes: number;
  estimatedR2GetCount: number;
  manifestSha256: string;
  filePolicyVersion: string;
  packerVersion: string;
  sourceType: string;
  sourceName: string | null;
  sourceFileCount: number;
  sourceSizeBytes: number;
  excludedFileCount: number;
  excludedSizeBytes: number;
  createdAt: string;
  publishedAt: string | null;
  uploaderName: string | null;
  sourceUrl: string | null;
};

export type ExternalWorkInput = WorkVisibilityInput & {
  referenceDuration?: string | null;
  usesUnsupportedManiac?: boolean;
  moreInfo: WorkMoreInfo[];
  user: ArchiveUser;
  originalTitle: string;
  chineseTitle: string | null;
  description: string | null;
  genre?: string | null;
  originalReleaseDate: string | null;
  engineFamily: string;
  isOriginal: boolean;
  isTranslation: boolean;
  language: string;
  aliases: string[];
  tags: string[];
  characters: CharacterCreditSelection[];
  authors: CreatorSelection[];
  extraStaff?: StaffCredit[];
  translators: CreatorSelection[];
  coverBlobSha256: string;
  previewBlobSha256s: string[];
  downloadUrl: string;
};

export type UserWorkListItem = {
  work: GameWorkSummary;
  occurredAt: string;
  favorite: FavoriteDetails | null;
};

export type UploaderWorkEdit = AdminWorkEdit & {
  distribution: "archive" | "external";
  externalDownloadUrl: string | null;
  hasCurrentArchive: boolean;
};

export type UploaderWorkUpdateInput = WorkVisibilityInput & {
  referenceDuration?: string | null;
  usesUnsupportedManiac: boolean;
  moreInfo: WorkMoreInfo[];
  user: ArchiveUser;
  workId: number;
  distribution: "archive" | "external";
  originalTitle: string;
  chineseTitle: string | null;
  description: string | null;
  genre?: string | null;
  originalReleaseDate: string | null;
  engineFamily: string;
  isOriginal: boolean;
  isTranslation: boolean;
  language: string;
  // Compatibility input only; persisted works use audience for access control.
  status?: "published" | "hidden";
  aliases: string[];
  tags: string[];
  characters: CharacterCreditSelection[];
  authors: CreatorSelection[];
  extraStaff?: StaffCredit[];
  translators: CreatorSelection[];
  coverBlobSha256: string;
  previewBlobSha256s: string[];
  downloadUrl: string | null;
};

export type PaginatedGameSearch = {
  items: GameWorkSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};
