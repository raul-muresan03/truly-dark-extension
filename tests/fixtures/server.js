"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const HOST = "127.0.0.1";
const PORT = 4173;
const fixturesDir = __dirname;

function sendHtml(res, status, body) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(body);
}

function serveStaticHtml(req, res, pathname) {
  const fileName = path.basename(pathname);
  const filePath = path.join(fixturesDir, fileName);
  if (
    path.dirname(filePath) !== fixturesDir ||
    !fileName.endsWith(".html")
  ) {
    sendHtml(res, 404, "<h1>404 Not Found</h1>");
    return;
  }
  fs.readFile(filePath, (error, data) => {
    if (error) {
      sendHtml(res, 404, "<h1>404 Not Found</h1>");
      return;
    }
    sendHtml(res, 200, data);
  });
}

function handleSlowStream(res) {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.write(
    "<!doctype html><html><head><title>Slow Stream Flashbang Test</title><style>html,body{background:#ffffff !important;color:#000000 !important;}</style></head>",
  );
  setTimeout(() => {
    res.end(
      '<body><div style="background:#ffffff !important;padding:40px;min-height:100vh"><h1>Loaded after 600ms</h1><p>If you saw white during the 600ms wait or on F5 refresh, flashbang protection FAILED.</p></div></body></html>',
    );
  }, 600);
}

function handleDelayedDarkCssPage(res) {
  sendHtml(
    res,
    200,
    [
      "<!doctype html>",
      '<html><head><title>Delayed Dark CSS Test</title>',
      '<link rel="stylesheet" href="/slow-dark.css">',
      "<style>html,body{background:#ffffff;color:#000000;}</style>",
      "</head><body>",
      "<h1>Delayed Dark CSS</h1>",
      "<p>This page turns dark only when /slow-dark.css arrives after 200ms. The extension must re-probe on window load and preserve the native dark result.</p>",
      "</body></html>",
    ].join(""),
  );
}

function handleSlowDarkCss(res) {
  setTimeout(() => {
    res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
    res.end("body { background: #111318; color: #e5e7eb; }\n");
  }, 200);
}

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = new URL(req.url, `http://${HOST}:${PORT}`).pathname;
  } catch (error) {
    sendHtml(res, 400, "<h1>400 Bad Request</h1>");
    return;
  }

  if (pathname === "/slow-stream") {
    handleSlowStream(res);
  } else if (pathname === "/delayed-dark-css") {
    handleDelayedDarkCssPage(res);
  } else if (pathname === "/slow-dark.css") {
    handleSlowDarkCss(res);
  } else if (pathname === "/") {
    serveStaticHtml(req, res, "/index.html");
  } else if (pathname.endsWith(".html")) {
    serveStaticHtml(req, res, pathname);
  } else {
    sendHtml(res, 404, "<h1>404 Not Found</h1>");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Fixtures server listening on http://${HOST}:${PORT}`);
});
