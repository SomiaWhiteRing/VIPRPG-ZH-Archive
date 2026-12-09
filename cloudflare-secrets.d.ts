interface CloudflareEnv {
  DOWNLOAD_CORE_BYTES?: string;
  PROFILE_TIMELINE_CLIENT?: string;
  PROFILE_COMMENTS_CLIENT?: string;
  CATALOG_CHARACTERS_CLIENT?: string;
  CATALOG_CREATORS_CLIENT?: string;
  CATALOG_GAMES_CLIENT?: string;
  CATALOG_TAGS_CLIENT?: string;
  CATALOG_REVISION_REUSE_MS?: string;
  AUTH_SECRET?: string;
  NETPLAY_HK_IDENTITY_KEY?: string;
  GYOKURO_V12_SPACE_ID?: string;
  GYOKURO_V11_SPACE_ID?: string;
  TOY_NETPLAY_WORK_ID?: string;
  BOOTSTRAP_ADMIN_EMAIL?: string;
  WEB_PUSH_ENABLED?: string;
  WEB_PUSH_PUBLIC_KEY?: string;
  WEB_PUSH_PRIVATE_KEY?: string;
  WEB_PUSH_SUBJECT?: string;
}

// Wired by the deploy command after the independent image service exists.
interface CloudflareEnv {
  PUBLIC_IMAGE_CACHE?: Service<import("./worker/public-images").default>;
}
