"use strict";

// An environment for CLI child processes that shares nothing with the person running the suite: no real HOME (the
// CLI reads ~/.codex, ~/.snipara and ~/.config), no inherited session ids, API keys or NODE_OPTIONS. One home per
// test file, removed when the file's process exits. Pattern from workflow-session-boundaries.test.js.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

let root;

function isolatedRoot() {
  if (!root) {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "snipara-cli-test-home-"));
    process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
  }
  return root;
}

function isolatedEnv(extra = {}) {
  const base = isolatedRoot();
  const home = path.join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  return {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    TMPDIR: process.env.TMPDIR || os.tmpdir(),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(home, "gitconfig"),
    GIT_AUTHOR_NAME: "Snipara Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Snipara Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
    LANG: "C.UTF-8",
    NO_COLOR: "1",
    SNIPARA_COMPANION_SKIP_NPM_VERSION_CHECK: "1",
    ...extra,
  };
}

module.exports = { isolatedEnv };
