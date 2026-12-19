#!/usr/bin/env node
import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { config } from "./config.js";
import { SERVER_NAME, SERVER_VERSION, createServer } from "./server.js";

// stdout is the MCP channel in stdio mode: all logging goes to stderr.
const log = (...a: unknown[]) => console.error(`[${SERVER_NAME}]`, ...a);

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

async function runStdio() {
  const server = createServer();
  await server.connect(new StdioServerTransport());
  log(`v${SERVER_VERSION} running on stdio -> Tally ${config.host}:${config.port} | write=${config.allowWrite} delete=${config.allowDelete}`);
}

async function runHttp() {
  if (!config.http.token) {
    log("MCP_AUTH_TOKEN is required for HTTP mode. Refusing to start without authentication.");
    process.exit(1);
  }
  const httpServer = http.createServer(async (req, res) => {
    try {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, name: SERVER_NAME, version: SERVER_VERSION }));
        return;
      }
      if (!req.url?.startsWith("/mcp")) {
        res.writeHead(404).end("Not found");
        return;
      }
      const auth = req.headers.authorization ?? "";
      if (!auth.startsWith("Bearer ") || !safeEqual(auth.slice(7), config.http.token)) {
        res.writeHead(401, { "WWW-Authenticate": "Bearer" }).end("Unauthorized");
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405, { Allow: "POST" }).end("Method not allowed (stateless server: POST only)");
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req) {
        size += (c as Buffer).length;
        if (size > 5_000_000) {
          res.writeHead(413).end("Payload too large");
          return;
        }
        chunks.push(c as Buffer);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      // Stateless: a fresh server + transport per request. Tally calls are serialised in the client anyway.
      const server = createServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      log("HTTP error:", e);
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null }));
    }
  });
  httpServer.listen(config.http.port, config.http.host, () => log(`v${SERVER_VERSION} HTTP on http://${config.http.host}:${config.http.port}/mcp (bearer auth) -> Tally ${config.host}:${config.port}`));
}

const main = process.argv.includes("--http") ? runHttp : runStdio;
main().catch((e) => {
  log("Fatal:", e);
  process.exit(1);
});
