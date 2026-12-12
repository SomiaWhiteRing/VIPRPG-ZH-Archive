import { SearchView } from "@/app/search/page";
import InstalledGamesPage from "@/app/installed/page";
import MaterialSearchPage from "@/app/material-search/page";
import { Interactive } from "./interactive";
import type { DocumentLocation } from "./island";

export function LocalLibrary(location: DocumentLocation) {
  return <Interactive {...location}><InstalledGamesPage /></Interactive>;
}

export function MaterialSearch(location: DocumentLocation) {
  return <Interactive {...location}><MaterialSearchPage /></Interactive>;
}

export function Search(location: DocumentLocation) {
  return <Interactive {...location}>
    <SearchView locale={location.locale} counts={{}} query="" scope="works" page={1}
      result={null} discussions={null} directory={null} />
  </Interactive>;
}
