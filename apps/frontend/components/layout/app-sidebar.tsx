"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { IconChevronDown, IconLogin, IconPlus, IconSettings } from "@tabler/icons-react";
import { Code2 } from "lucide-react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Sidebar,
  SidebarFooter,
  SidebarHeader,
  SidebarInput,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { useSession } from "@/hooks/use-session";
import { SidebarSessions } from "./sidebar-sessions";
import { Button } from "../ui/button";

export function AppSidebar() {
  const pathname = usePathname();
  const { isMobile, setOpenMobile, state } = useSidebar();
  const [query, setQuery] = useState("");
  const auth = useSession();
  const signedIn = auth.status === "signed-in";
  const search = query.trim();

  function closeMobileSidebar() {
    if (isMobile) setOpenMobile(false);
  }

  return (
    <Sidebar
      collapsible="offcanvas"
      variant="sidebar"
      inert={!isMobile && state === "collapsed" ? true : undefined}
    >
      <SidebarHeader className="gap-2.5 px-3 pt-3 group-data-[collapsible=icon]:px-2">
        <div className="flex items-center gap-1 group-data-[collapsible=icon]:flex-col">
          <SidebarMenuButton
            aria-label="OpenDevin home"
            tooltip="OpenDevin home"
            className="h-9 min-w-0 gap-2.5 px-0 font-semibold group-data-[collapsible=icon]:p-0!"
            render={<Link href="/home" onNavigate={closeMobileSidebar} />}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
              <Code2 aria-hidden="true" />
            </span>
            <span className="truncate">OpenDevin</span>
          </SidebarMenuButton>
          {/*<SidebarTrigger className="shrink-0 text-muted-foreground" />*/}
        </div>

        {signedIn && (
          <>
            <div className="flex group-data-[collapsible=icon]:hidden gap-1">
              <SidebarInput
                aria-label="Search sessions"
                className="h-full"
                placeholder="Search sessions…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />

              <Button
                aria-label="New session"
                size="icon-lg"
                variant={"ghost"}
                render={<Link href="/home" onNavigate={closeMobileSidebar} />}
              >
                <IconPlus aria-hidden="true" />
              </Button>
              <Button
                aria-label="Settings"
                aria-current={pathname === "/home/settings" ? "page" : undefined}
                className="aria-[current=page]:bg-sidebar-accent"
                size="icon-lg"
                variant={"ghost"}
                render={<Link href="/home/settings" onNavigate={closeMobileSidebar} />}
              >
                <IconSettings aria-hidden="true" />
              </Button>
            </div>
          </>
        )}

        {(auth.status === "signed-out" || auth.status === "unavailable") && (
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Sign in"
                render={<Link href="/home/login" onNavigate={closeMobileSidebar} />}
              >
                <IconLogin aria-hidden="true" />
                <span>Sign in</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        )}
      </SidebarHeader>

      {signedIn && (
        <>
          <div className="h-full p-2 overflow-scroll scrollbar-none">
            <SidebarSessions search={search} pathname={pathname} onNavigate={closeMobileSidebar} />
          </div>
          <SidebarFooter className="shrink-0 border-t border-sidebar-border px-2 group-data-[collapsible=icon]:hidden">
            <Collapsible>
              <CollapsibleTrigger className="flex w-full items-center gap-2  text-left text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-sidebar-foreground p-1">
                Archived sessions
                <IconChevronDown
                  aria-hidden="true"
                  className="ml-auto size-3.5 transition-transform group-data-open:rotate-180"
                />
              </CollapsibleTrigger>
              <CollapsibleContent className="max-h-[38svh] overflow-y-auto overscroll-contain">
                <nav aria-label="Archived sessions" className="pt-1.5">
                  <SidebarSessions
                    archived
                    search={search}
                    pathname={pathname}
                    onNavigate={closeMobileSidebar}
                  />
                </nav>
              </CollapsibleContent>
            </Collapsible>
          </SidebarFooter>
        </>
      )}

      <SidebarRail />
    </Sidebar>
  );
}
