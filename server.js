#!/usr/bin/env node
/*
 * Zero-dependency static server for local development and smoke testing.
 * Production deployments should use any static host with HTTPS.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const http = require("http");

const ROOT = __dirname;
const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT) || 8080;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8"
};

const server = http.createServer((request, response) => {
  let pathname;

  try {
    pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  } catch (error) {
    response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Bad request");
    return;
  }

  if (pathname === "/") pathname = "/index.html";

  const filePath = path.join(ROOT, pathname);

  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }

    const extension = path.extname(filePath).toLowerCase();
    const immutable = extension === ".png" || extension === ".svg";
    const basename = path.basename(filePath).toLowerCase();
    const noCache = /\.html$/.test(filePath) ||
      ["app.js", "core.js", "style.css", "sw.js", "manifest.webmanifest"].includes(basename);

    response.writeHead(200, {
      "Content-Type": MIME[extension] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": noCache ? "no-cache" : (immutable ? "public, max-age=86400" : "no-cache")
    });
    response.end(data);
  });
});

server.listen(PORT, HOST, () => {
  console.log("CridoSales running at http://" + HOST + ":" + PORT);
});