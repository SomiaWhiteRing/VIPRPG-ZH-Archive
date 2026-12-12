import { InboxReadOnView } from "@/app/inbox/read-on-view";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { DiscussionWorkspace } from "../workspace";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) =>
  pageMetaDescriptors(loaderData?.pageMetadata, error, loaderData?.locale ?? pageMetadataLocale(location.search, matches));

export default function TopicPage() {
  const {
    viewer,
    detail,
    returnTo,
    initialReply,
    inboxItem,
    interaction,
    displayed,
    renderData0,
  } = useLoaderData<typeof loader>();
  return (
    <>
      {displayed && inboxItem && !inboxItem.readAt && interaction ? (
        <InboxReadOnView
          itemId={inboxItem.id}
          topicId={interaction.topicId}
          postNumber={interaction.postNumber}
          commentId={interaction.commentId}
        />
      ) : null}
      <DiscussionWorkspace
        key={detail.topic.id}
        viewer={viewer}
        emojis={renderData0}
        initialDetail={detail}
        returnTo={returnTo}
        initialReply={initialReply}
      />
    </>
  );
}

export { default as ErrorBoundary } from "@/app/discussions/error";
