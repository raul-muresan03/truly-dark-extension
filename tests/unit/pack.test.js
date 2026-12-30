"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const rootDir = path.join(__dirname, "..", "..");

test("packExtension builds a valid .xpi containing only runtime extension files", () => {
  const { packExtension } = require("../../scripts/pack.js");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "td-pack-"));
  const outPath = path.join(tmpDir, "test.xpi");

  try {
    const result = packExtension({ rootDir, outPath });
    assert.equal(result.outPath, outPath);
    assert.ok(fs.existsSync(outPath), ".xpi file must exist");
    assert.ok(result.files.includes("manifest.json"));
    assert.ok(result.files.includes("icons/icon.svg"));
    assert.ok(result.files.includes("src/background/index.js"));
    assert.ok(result.files.includes("src/content/prepaint.css"));
    assert.ok(result.files.includes("src/content/force-flag.js"));
    assert.ok(result.files.includes("src/popup/popup.html"));

    for (const file of result.files) {
      assert.ok(!file.startsWith("tests/"), `unexpected test file: ${file}`);
      assert.ok(!file.startsWith("docs/"), `unexpected doc file: ${file}`);
      assert.ok(!file.startsWith(".git/"), `unexpected git file: ${file}`);
      assert.notEqual(file, "package.json");
      assert.notEqual(file, "AGENTS.md");
      assert.notEqual(file, "README.md");
    }

    // Verify ZIP archive integrity with system unzip
    execFileSync("unzip", ["-t", outPath], { stdio: "pipe" });
    const listing = execFileSync("unzip", ["-Z1", outPath], {
      encoding: "utf8",
    })
      .trim()
      .split(/\r?\n/);
    assert.ok(listing.includes("manifest.json"));
    assert.ok(listing.includes("src/content/scanner.js"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
