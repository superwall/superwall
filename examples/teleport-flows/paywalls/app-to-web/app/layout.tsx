import type { PropsWithChildren } from "react";
import { Shell } from "@/components/Shell";

export default function Layout({ children }: PropsWithChildren) {
  return <Shell>{children}</Shell>;
}
