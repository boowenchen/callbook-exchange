import { defineConfig, type Plugin } from "vitest/config";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";

const SECURITY_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "credentialless",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

function zamaEncryptWorkerPlugin(): Plugin {
  const workerSrc = path.resolve(
    __dirname,
    "node_modules/@zama-fhe/sdk/dist/esm/encrypt.worker.js"
  );
  return {
    name: "zama-encrypt-worker-static",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === "/encrypt.worker.js" && fs.existsSync(workerSrc)) {
          res.setHeader("Content-Type", "application/javascript; charset=utf-8");
          res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
          fs.createReadStream(workerSrc).pipe(res);
          return;
        }
        next();
      });
    },
    writeBundle(options) {
      const outDir = options.dir ?? path.resolve(__dirname, "dist");
      if (fs.existsSync(workerSrc)) {
        fs.copyFileSync(workerSrc, path.join(outDir, "encrypt.worker.js"));
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), zamaEncryptWorkerPlugin()],
  resolve: {
    alias: {
      "@repo": path.resolve(__dirname, "../.."),
    },
  },
  server: {
    headers: SECURITY_HEADERS,
    fs: {
      allow: [path.resolve(__dirname, "../..")],
    },
  },
  preview: {
    headers: SECURITY_HEADERS,
  },
  build: {
    target: "esnext",
    outDir: "dist",
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom"],
          viem: ["viem"],
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
  },
});
