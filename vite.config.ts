import { defineConfig } from "vitest/config";
import { searchForWorkspaceRoot, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import path from "path";
import { viteStylePolicy } from "./scripts/app-style-policy.mjs";
import { frameCostPlugin } from "./scripts/frame-cost-dev-server.mjs";

const host = process.env.TAURI_DEV_HOST;

function coldSpaceAuditPlugin(): Plugin {
  const payloadPath = process.env.MINE_COLD_SPACE_SNAPSHOT_PATH;
  const assetRoot = process.env.MINE_COLD_SPACE_ASSET_ROOT;
  return {
    name: "mine-cold-space-audit-data",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        if (url.pathname === "/__cold-space-snapshot") {
          if (!payloadPath) {
            response.statusCode = 404;
            response.end("cold-space payload is not configured");
            return;
          }
          response.setHeader("Content-Type", "application/json; charset=utf-8");
          response.end(fs.readFileSync(payloadPath));
          return;
        }
        if (url.pathname !== "/__cold-space-asset") {
          next();
          return;
        }
        const requested = url.searchParams.get("path");
        if (!assetRoot || !requested) {
          response.statusCode = 404;
          response.end();
          return;
        }
        const allowed = path.resolve(assetRoot);
        const resolved = path.resolve(requested);
        if (resolved !== allowed && !resolved.startsWith(`${allowed}${path.sep}`)) {
          response.statusCode = 403;
          response.end();
          return;
        }
        try {
          const extension = path.extname(resolved).toLowerCase();
          const contentType = extension === ".png"
            ? "image/png"
            : extension === ".webp"
              ? "image/webp"
              : "image/jpeg";
          response.setHeader("Content-Type", contentType);
          response.end(fs.readFileSync(resolved));
        } catch {
          response.statusCode = 404;
          response.end();
        }
      });
    },
  };
}

export default defineConfig(async ({ command }) => {
  // The dev server gives its pages the app's `style-src` with a nonce, so a
  // `<style>` without it is refused here as in Mine (ARCHITECTURE.md, 078).
  const style = viteStylePolicy(command);
  return {
    // The frame cost of the debug copy (SPEC_GLASS_ROW.md, СР19): only the
    // dev server of a debug build under Tauri.
    plugins: [react(), tailwindcss(), coldSpaceAuditPlugin(), frameCostPlugin()],
    html: style.html,
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    build: {
      rollupOptions: {
        // One HTML entry per kind of page: a tab, the settings window and the
        // tab bar of every tab window (SPEC_TABS.md, «Термины»).
        input: {
          main: path.resolve(__dirname, "index.html"),
          settings: path.resolve(__dirname, "settings.html"),
          tabbar: path.resolve(__dirname, "tabbar.html"),
          // The menu panel, the window menus are drawn in (DESIGN_SYSTEM.md,
          // «Меню в отдельном окне»).
          menuPanel: path.resolve(__dirname, "menu-panel.html"),
          // The outside window: what does not fit in an app window
          // (SPEC_OUTSIDE_WINDOW.md, НО1).
          outsideWindow: path.resolve(__dirname, "outside-window.html"),
        },
      },
    },
    test: {
      globals: true,
      environment: "jsdom",
      setupFiles: ["./src/test/setup.ts"],
      include: [
        "src/**/*.test.{ts,tsx}",
        "extension/**/*.test.{ts,tsx}",
      ],
    },
    clearScreen: false,
    server: {
      headers: style.headers,
      port: 1420,
      strictPort: true,
      host: host || false,
      hmr: host
        ? {
            protocol: "ws",
            host,
            port: 1421,
          }
        : undefined,
      watch: {
        ignored: ["**/src-tauri/**"],
      },
      // A worktree's node_modules can be a link to the main checkout's: the
      // files behind it (KaTeX fonts) are served from their real path.
      fs: {
        allow: [
          searchForWorkspaceRoot(process.cwd()),
          ...(fs.existsSync("node_modules") ? [fs.realpathSync("node_modules")] : []),
        ],
      },
    },
  };
});
