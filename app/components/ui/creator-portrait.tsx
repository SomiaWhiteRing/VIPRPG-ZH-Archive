import { cn } from "@/lib/ui/cn";
import { useMessages } from "@/lib/i18n/react";

export function CreatorPortrait({
  avatarBlobSha256,
  className,
  decorative = false,
  name,
  size = 192,
}: {
  avatarBlobSha256: string | null;
  className?: string;
  decorative?: boolean;
  name: string;
  size?: number;
}) {
  const t = useMessages();
  const initial = [...name.trim()][0] ?? t("avatar.creatorInitial");
  return avatarBlobSha256 ? (
    <img
      alt={decorative ? "" : t("avatar.imageAlt", { name })}
      aria-hidden={decorative || undefined}
      className={cn(
        "aspect-square shrink-0 rounded-md border border-border object-cover",
        className,
      )}
      height={size}
      src={`/api/media/blobs/${avatarBlobSha256}`}
      width={size}
      loading="lazy"
    />
  ) : (
    <span
      role={decorative ? undefined : "img"}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : t("avatar.noImage", { name })}
      className={cn(
        "grid size-48 aspect-square shrink-0 place-items-center rounded-md border border-border bg-muted/15 font-serif text-4xl font-bold text-muted",
        className,
      )}
    >
      {initial}
    </span>
  );
}
