import { BRAND } from "@cucabot/contract";
import { Toaster } from "@cucabot/ui/components/sonner";
import { TooltipProvider } from "@cucabot/ui/components/tooltip";
import appCss from "@cucabot/ui/globals.css?url";
import { themeScript } from "@cucabot/ui/hooks/use-theme";
import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, HeadContent, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { NotFound } from "#components/not-found";
import type { Services } from "#lib/services";

export interface RouterContext extends Services {
  readonly queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: BRAND.displayName },
      { name: "description", content: BRAND.tagline },
      { name: "theme-color", content: "#0B0D0B" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
    ],
    scripts: [{ children: themeScript }],
  }),
  notFoundComponent: NotFound,
  shellComponent: RootDocument,
});

function RootDocument({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <TooltipProvider delayDuration={300}>{children}</TooltipProvider>
        <Toaster />
        <Scripts />
      </body>
    </html>
  );
}
