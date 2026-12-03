import fs from "node:fs";
import path from "node:path";
import { DEFAULT_IGNORE_DIRS, MAX_SCAN_FILE_BYTES } from "../constants.js";

function loadIgnorePatterns(rootDir) {
  const ignoreFile = path.join(rootDir, ".rustconvertignore");
  if (!fs.existsSync(ignoreFile)) {
    return [];
  }
  return fs
    .readFileSync(ignoreFile, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

function matchesIgnore(relPosix, patterns) {
  for (const raw of patterns) {
    const clean = raw.replace(/^\/+|\/+$/g, "");
    if (!clean) {
      continue;
    }
    if (clean.includes("*")) {
      const escaped = clean
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*/g, ".*")
        .replace(/\*/g, "[^/]*");
      if (new RegExp(`(^|/)${escaped}(/|$)`).test(relPosix)) {
        return true;
      }
    } else if (relPosix === clean || relPosix.startsWith(`${clean}/`) || relPosix.includes(`/${clean}/`)) {
      return true;
    }
  }
  return false;
}

export function toPosixPath(filePath) {
  return filePath.split(path.sep).join("/");
}

export function isProbablyBinary(buffer) {
  const limit = Math.min(buffer.length, 4096);
  for (let i = 0; i < limit; i += 1) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}

export function readTextSafe(filePath, maxBytes = MAX_SCAN_FILE_BYTES) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size > maxBytes) {
    return null;
  }
  const buf = fs.readFileSync(filePath);
  if (isProbablyBinary(buf)) {
    return null;
  }
  return buf.toString("utf8");
}

/**
 * Recursively walk a repository, honoring default build/vendor exclusions and .rustconvertignore.
 */
export function walkRepository(rootDir, options = {}) {
  const root = path.resolve(rootDir);
  if (!fs.existsSync(root)) {
    throw new Error(`Target directory does not exist: ${root}`);
  }
  const stat = fs.statSync(root);
  if (!stat.isDirectory()) {
    throw new Error(`Target path is not a directory: ${root}`);
  }

  const ignoreDirs = new Set([...DEFAULT_IGNORE_DIRS, ...(options.extraIgnoreDirs || [])]);
  const ignorePatterns = loadIgnorePatterns(root);
  const maxFiles = options.maxFiles ?? 10000;
  const results = [];

  function visit(currentDir) {
    if (results.length >= maxFiles) {
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (results.length >= maxFiles) {
        return;
      }
      const absPath = path.join(currentDir, entry.name);
      const relPath = toPosixPath(path.relative(root, absPath));

      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        if (ignoreDirs.has(entry.name) || matchesIgnore(relPath, ignorePatterns)) {
          continue;
        }
        visit(absPath);
      } else if (entry.isFile()) {
        if (matchesIgnore(relPath, ignorePatterns)) {
          continue;
        }
        results.push({ absPath, relPath, name: entry.name });
      }
    }
  }

  visit(root);
  return results;
}
