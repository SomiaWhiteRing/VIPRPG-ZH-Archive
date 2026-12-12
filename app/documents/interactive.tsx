import type { ReactNode } from "react";
import { ConfirmProvider } from "@/app/components/ui/confirm-provider";
import { ToastProvider } from "@/app/components/ui/toast";
import { copyFaceEmojis } from "@/app/components/emojis/client";
import { Island, type DocumentLocation } from "./island";

export function Interactive({ children, ...location }: DocumentLocation & { children: ReactNode }) {
  return <Island {...location}>
    <ToastProvider>
      <ConfirmProvider><div className="contents" onCopy={copyFaceEmojis}>{children}</div></ConfirmProvider>
    </ToastProvider>
  </Island>;
}
