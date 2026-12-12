import type { ReactNode } from "react";
import type { HomePageData } from "@/app/.server/home-page-data";
import { HomeContent, RandomWorks } from "@/app/components/home/home-workspace";
import { AndroidClientBanner } from "@/app/components/home/android-client-banner";
import { ToastProvider } from "@/app/components/ui/toast";
import { Island, type DocumentLocation } from "./island";

export function Home({ location, data, banner, random }: {
  location: DocumentLocation; data: Omit<HomePageData, "randomWorks">; banner: ReactNode; random: ReactNode;
}) {
  return <Island {...location}><HomeContent {...data} banner={banner} random={random} /></Island>;
}

export function Shuffle({ location, works }: { location: DocumentLocation; works: HomePageData["randomWorks"] }) {
  return <Island {...location}><ToastProvider><RandomWorks randomWorks={works} /></ToastProvider></Island>;
}

export function Banner(props: DocumentLocation) {
  return <Island {...props}><AndroidClientBanner /></Island>;
}
