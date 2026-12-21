import { BRAND } from "@cucabot/contract";
import { createFileRoute, redirect } from "@tanstack/react-router";

/** Public documentation lives in the README; the dashboard's own docs are under `/<id>/docs`. */
export const Route = createFileRoute("/docs")({
  beforeLoad: () => {
    throw redirect({ href: `https://github.com/${BRAND.githubRepo}#readme`, statusCode: 302 });
  },
});
