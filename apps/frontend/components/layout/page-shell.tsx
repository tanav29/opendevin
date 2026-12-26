"use client";

import { IconArrowLeft } from "@tabler/icons-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

import { SidebarTrigger } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";

const PageTitleContext = createContext<Dispatch<
  SetStateAction<{ title: string; path: string } | null>
> | null>(null);

export function PageShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [pageTitle, setPageTitle] = useState<{ title: string; path: string } | null>(null);
  const title =
    pageTitle?.path === pathname
      ? pageTitle.title
      : pathname === "/home/settings"
        ? "Settings"
        : pathname.startsWith("/home/p/")
          ? "Loading…"
          : "Home";

  if (pathname.startsWith("/home/s/") || pathname.startsWith("/home/test/")) return children;

  return (
    <PageTitleContext.Provider value={setPageTitle}>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <header className="z-10 flex h-14 shrink-0 items-center gap-1.5 border-b px-2 sm:px-3">
          <SidebarTrigger />
          {pathname !== "/home" && pathname !== "/home/" && (
            <Button render={<Link href="/home" />} variant="ghost" size="icon">
              <IconArrowLeft className="size-4" />
            </Button>
          )}
          <h1 className="min-w-0 truncate font-serif text-md text-foreground">{title}</h1>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </PageTitleContext.Provider>
  );
}

export function PageTitle({ title }: { title: string }) {
  const setTitle = useContext(PageTitleContext);
  const pathname = usePathname();

  useEffect(() => {
    setTitle?.({ title, path: pathname });
  }, [setTitle, title, pathname]);

  return null;
}

export function PageContainer({
  children,
  size = "default",
  className,
}: {
  children: ReactNode;
  size?: "sm" | "default" | "wide";
  className?: string;
}) {
  const widths = { sm: "max-w-lg", default: "max-w-2xl", wide: "max-w-3xl" };
  return (
    <div className={cn("mx-auto w-full px-5 sm:px-8", widths[size], className)}>{children}</div>
  );
}
