import { createFileRoute } from "@tanstack/react-router";
import { proxyToApi } from "#lib/proxy";

export const Route = createFileRoute("/api/$")({
  server: {
    handlers: {
      GET: proxyToApi,
      POST: proxyToApi,
      PUT: proxyToApi,
      PATCH: proxyToApi,
      DELETE: proxyToApi,
    },
  },
});
