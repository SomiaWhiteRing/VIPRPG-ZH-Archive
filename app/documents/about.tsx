import AboutPage from "@/app/about/page";
import { Island, type DocumentLocation } from "./island";

export function About(props: DocumentLocation) {
  return <Island {...props}><AboutPage /></Island>;
}
