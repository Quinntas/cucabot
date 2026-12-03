import { isUnauthorized } from "@cucabot/client";
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { PageSkeleton, RouteError } from "#components/states";

/** Authenticated area. Rendered on the client so API calls carry the session cookie. */
export const Route = createFileRoute("/_app")({
  ssr: false,
  head: () => ({ meta: [{ name: "robots", content: "noindex, nofollow" }] }),
  beforeLoad: async ({ context, location }) => {
    const me = await context.queryClient
      .ensureQueryData(context.queries.me())
      .catch((error: unknown) => {
        if (isUnauthorized(error)) {
          throw redirect({ to: "/login", search: { redirect: location.href } });
        }
        throw error;
      });
    return { me };
  },
  pendingComponent: PageSkeleton,
  errorComponent: RouteError,
  component: Outlet,
});
