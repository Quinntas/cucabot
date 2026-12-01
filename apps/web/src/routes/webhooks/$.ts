import { createFileRoute } from "@tanstack/react-router";
import { proxyToApi } from "#lib/proxy";

export const Route = createFileRoute("/webhooks/$")({
  server: {
    handlers: {
      POST: proxyToApi,
    },
  },
});
