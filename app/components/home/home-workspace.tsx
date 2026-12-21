import { SharedSection } from "@/app/documents/section";
import { useArchiveDownload } from "@/app/components/use-archive-download";
import { useShowGameCardInteractionData } from "@/app/components/work/work-popularity-stats";
import { useMessages } from "@/lib/i18n/react";
import { requestJson } from "@/lib/ui/api-response";
import type { HomePageData } from "@/app/.server/home-page-data";
import type { GameCardSummary } from "@/lib/dto/db/game-library";
import { GameCard } from "@/app/components/home/game-card";
import { HomeCommunity } from "@/app/components/home/home-community";
import { HomePageLayout } from "@/app/components/home/home-page-layout";
import { Button } from "@/app/components/ui/button";
import { EmptyState } from "@/app/components/ui/empty-state";
import { PageContainer } from "@/app/components/ui/page-container";
import { PageHeader } from "@/app/components/ui/page-header";
import { useToast } from "@/app/components/ui/toast";
import { useEffect, useState, type ReactNode } from "react";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";

export function HomeWorkspace({ randomWorks, ...content }: HomePageData) {
  return <HomeContent {...content} random={<RandomWorks randomWorks={randomWorks} />} />;
}

export function HomeContent({ recentWorks, recentOriginalWorks, recommendedWorks, topics, banner, random }:
  Omit<HomePageData, "randomWorks"> & { banner?: ReactNode; random: ReactNode }) {
  const t = useMessages();
  return (
    <PageContainer>
      <HomePageLayout
        main={<section
          className="min-w-0 scroll-mt-24"
          id="recent-updates"
          aria-labelledby="recent-heading"
        >
          <PageHeader
            compact
            title={t("home.recent")}
            titleId="recent-heading"
            actions={
              <Link
                className="shrink-0 whitespace-nowrap text-sm font-bold text-primary hover:text-accent"
                to="/games"
              >
                {t("home.all")}
              </Link>
            }
          />
          <div className="mt-5">
            <HomeWorkGrid works={recentWorks} prioritizeImages titleAs="h2" />
          </div>
        </section>}
        sidebar={<HomeCommunity topics={topics} banner={banner} showKohaku />}
      />

      <section
        className="mt-7 flex flex-col gap-4 border-t-2 border-foreground pt-5 min-[561px]:mt-8 min-[561px]:gap-5 min-[561px]:pt-6 min-[851px]:mt-11 min-[851px]:flex-row min-[851px]:gap-6 min-[1101px]:gap-8 scroll-mt-24"
        id="recent-original"
        aria-labelledby="original-heading"
      >
        <div className="flex shrink-0 items-end justify-between gap-3 min-[851px]:block min-[851px]:w-[135px] min-[1101px]:w-[170px]">
          <div className="min-w-0 wrap-anywhere">
            <h2
              className="text-2xl font-bold tracking-tight"
              id="original-heading"
            >
              {t("home.original")}
            </h2>
          </div>
          <Link
            className="ml-auto shrink-0 whitespace-nowrap text-sm font-bold text-primary hover:text-accent min-[851px]:mt-5 min-[851px]:inline-block"
            to="/games?original=1"
          >
            {t("home.all")}
          </Link>
        </div>
        <div className="min-w-0 flex-1">
          <HomeWorkGrid original works={recentOriginalWorks} />
        </div>
      </section>

      <section
        className="mt-7 flex flex-col gap-4 border-t-2 border-foreground pt-5 min-[561px]:mt-8 min-[561px]:gap-5 min-[561px]:pt-6 min-[851px]:mt-11 min-[851px]:flex-row min-[851px]:gap-6 min-[1101px]:gap-8 scroll-mt-24"
        id="home-recommendations"
        aria-labelledby="recommendations-heading"
      >
        <h2
          className="shrink-0 text-2xl font-bold tracking-tight min-[851px]:w-[135px] min-[1101px]:w-[170px]"
          id="recommendations-heading"
        >
          {t("home.recommended")}
        </h2>
        <div className="min-w-0 flex-1">
          <HomeWorkGrid singleRow works={recommendedWorks} emptyTitle={t("home.noRecommendations")} />
        </div>
      </section>

      {random}
    </PageContainer>
  );
}

export function RandomWorks({ randomWorks }: Pick<HomePageData, "randomWorks">) {
  const t = useMessages();
  const [randomSelection, setRandomSelection] = useState(randomWorks);
  const [randomBusy, setRandomBusy] = useState(false);
  const toast = useToast();
  useEffect(() => setRandomSelection(randomWorks), [randomWorks]);

  async function refreshRandomWorks() {
    if (randomBusy) return;
    setRandomBusy(true);
    try {

      const result = await requestJson("/api/works/random") as { ok: boolean; works: GameCardSummary[]; detail?: string };

      setRandomSelection(result.works);
    } catch (error) {
      toast.error(error instanceof Error ? error : t("home.randomFailure"));
    } finally {
      setRandomBusy(false);
    }
  }
  return (
    <section
      className="mt-7 flex flex-col gap-4 border-t-2 border-foreground pt-5 min-[561px]:mt-8 min-[561px]:gap-5 min-[561px]:pt-6 min-[851px]:mt-11 min-[851px]:flex-row min-[851px]:gap-6 min-[1101px]:gap-8 scroll-mt-24"
      id="random-works"
      aria-labelledby="random-heading"
    >
      <div className="flex shrink-0 items-end justify-between gap-3 min-[851px]:block min-[851px]:w-[135px] min-[1101px]:w-[170px]">
        <div className="min-w-0 wrap-anywhere">
          <h2
            className="text-2xl font-bold tracking-tight"
            id="random-heading"
          >
            {t("home.random")}
          </h2>
        </div>
        <Button
          variant="ghost"
          className="ml-auto min-h-0 rounded-none p-0 font-bold text-primary hover:bg-transparent hover:text-accent min-[851px]:mt-5"
          type="button"
          disabled={randomBusy}
          aria-controls="random-work-grid"
          onClick={() => void refreshRandomWorks()}
        >
          {t("home.shuffle")}
        </Button>
      </div>
      <div
        className="min-w-0 flex-1"
        id="random-work-grid"
        aria-busy={randomBusy}
      >
        <HomeWorkGrid singleRow works={randomSelection} />
      </div>
    </section>
  );
}

function HomeWorkGrid({
  works,
  original = false,
  singleRow = false,
  prioritizeImages = false,
  emptyTitle,
  titleAs = "h3",
}: {
  works: GameCardSummary[];
  original?: boolean;
  singleRow?: boolean;
  prioritizeImages?: boolean;
  emptyTitle?: string;
  titleAs?: "h2" | "h3";
}) {
  const t = useMessages();
  const { includePlayer } = useArchiveDownload();
  const showCounts = useShowGameCardInteractionData();
  if (!works.length) {
    return (
      <EmptyState
        title={emptyTitle ?? (original ? t("home.noOriginal") : t("home.noWorks"))}
        variant="plain"
        className="py-6"
      />
    );
  }

  return (
    <SharedSection name="home-cards" inputs={[original, singleRow, prioritizeImages, titleAs, includePlayer, showCounts, works]}>
      <div className="@container min-w-0">
        <div
          className={`grid grid-cols-2 gap-x-2.5 gap-y-3 @min-[609px]:grid-cols-3 @min-[609px]:gap-3.5 @min-[889px]:grid-cols-4 @min-[889px]:gap-4 ${
            original || singleRow
              ? "@min-[609px]:@max-[889px]:[&>*:nth-child(n+4)]:hidden"
              : "@max-[609px]:[&>*:nth-child(n+7)]:hidden @max-[889px]:[&>*:nth-child(n+10)]:hidden"
          }`}
        >
          {works.map((work, index) => (
            <GameCard
              key={work.id}
              work={work}
              imagePriority={prioritizeImages && index < 4}
              titleAs={titleAs}
            />
          ))}
        </div>
      </div>
    </SharedSection>
  );
}
