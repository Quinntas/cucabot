import { resolveAgentDocsPath } from "@cucabot/contract";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const agentDocsDevPlugin = (): Plugin => ({
  name: "cucabot-agent-docs",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        next();
        return;
      }
      const host = req.headers.host ?? "localhost:3001";
      const url = new URL(req.url ?? "/", `http://${host}`);
      const payload = resolveAgentDocsPath(url.pathname, { serverUrl: url.origin });
      if (payload === undefined) {
        next();
        return;
      }
      res.writeHead(payload.status, {
        "content-type": payload.contentType,
        "cache-control": "public, max-age=300",
        "x-content-type-options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : payload.body);
    });
  },
});

export default defineConfig({
  server: { port: 3001 },
  plugins: [agentDocsDevPlugin(), tailwindcss(), tanstackStart(), viteReact()],
});
