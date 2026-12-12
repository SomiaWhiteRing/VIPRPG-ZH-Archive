import { CommentPanel } from "@/app/components/comments/comment-panel";
import type { CreatorDetailData } from "@/app/creators/[id]/detail.server";
import { translate } from "@/lib/i18n/core";
import { Interactive } from "./interactive";
import type { DocumentLocation } from "./island";

export function CreatorComments({ location, id, comments }: {
  location: DocumentLocation; id: number; comments: CreatorDetailData["comments"];
}) {
  return <Interactive {...location}>
    <CommentPanel currentUserId={null} initialComments={comments.items} initialTotal={comments.total}
      placeholder={translate(location.locale, "creator.commentPlaceholder")} target={{ kind: "creator", id }} />
  </Interactive>;
}
