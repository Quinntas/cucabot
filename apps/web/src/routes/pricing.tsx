import { createFileRoute, redirect } from "@tanstack/react-router";

/** `/pricing` is a section of the landing page; people type it and link to it. */
export const Route = createFileRoute("/pricing")({
  beforeLoad: () => {
    throw redirect({ to: "/", hash: "pricing", statusCode: 301 });
  },
});
