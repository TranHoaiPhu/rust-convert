import fs from "node:fs";
import path from "node:path";

const DIRECT_MANIFESTS = [
  "package.json",
  "plugin.json",
  "gemini-extension.json",
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
  ".cursor-plugin/plugin.json",
];

const MARKETPLACE_MANIFESTS = [
  ".claude-plugin/marketplace.json",
  ".agents/plugins/marketplace.json",
];

const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MD_LINK_RE = /!?\[[^\]]*\]\(([^)]+)\)/g;

function parseFrontmatter(markdown) {
  const lines = markdown.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return { error: "missing opening --- frontmatter delimiter" };
  }
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return { error: "missing closing --- frontmatter delimiter" };
  }
  const fields = {};
  let currentKey = null;
  for (let i = 1; i < end; i += 1) {
    const line = lines[i];
    const match = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
    if (match) {
      currentKey = match[1];
      const val = match[2].trim();
      fields[currentKey] = val === ">-" || val === "|" ? "" : val.replace(/^["']|["']$/g, "");
    } else if (currentKey && /^\s+/.test(line)) {
      fields[currentKey] = `${fields[currentKey]} ${line.trim()}`.trim();
    }
  }
  return { fields, bodyLines: lines.slice(end + 1) };
}

function stripCodeFences(lines) {
  const out = [];
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) {
      out.push(line);
    }
  }
  return out;
}

function checkLocalAsset(root, relPath, sourceLabel, errors) {
  if (!relPath || /^https?:\/\//i.test(relPath)) {
    return;
  }
  if (!fs.existsSync(path.join(root, relPath))) {
    errors.push(`${sourceLabel}: referenced file missing (${relPath})`);
  }
}

/**
 * Validate cross-harness plugin manifests, Pi package entries, hooks, assets, and SKILL.md compliance.
 */
export function validatePluginRepository(rootDir) {
  const root = path.resolve(rootDir);
  const errors = [];
  const checks = [];

  const pkgPath = path.join(root, "package.json");
  if (!fs.existsSync(pkgPath)) {
    return { ok: false, checks: [], errors: ["package.json not found"] };
  }

  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  } catch (err) {
    return { ok: false, checks: [], errors: [`package.json invalid JSON: ${err.message}`] };
  }

  const expectedName = pkg.name;
  const expectedVersion = pkg.version;

  for (const rel of DIRECT_MANIFESTS) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      errors.push(`Missing manifest: ${rel}`);
      continue;
    }
    try {
      const data = JSON.parse(fs.readFileSync(full, "utf8"));
      if (data.name !== expectedName) {
        errors.push(`${rel}: name "${data.name}" does not match package.json "${expectedName}"`);
      }
      if (data.version !== expectedVersion) {
        errors.push(`${rel}: version "${data.version}" does not match package.json "${expectedVersion}"`);
      }
      checkLocalAsset(root, data.logo, rel, errors);
      checkLocalAsset(root, data.contextFileName, rel, errors);
      if (data.interface) {
        checkLocalAsset(root, data.interface.logo, rel, errors);
        checkLocalAsset(root, data.interface.composerIcon, rel, errors);
      }
      if (data.extensions?.["com.openai"]?.interface) {
        checkLocalAsset(root, data.extensions["com.openai"].interface.logo, rel, errors);
        checkLocalAsset(root, data.extensions["com.openai"].interface.composerIcon, rel, errors);
      }
      checks.push(`manifest:${rel}`);
    } catch (err) {
      errors.push(`${rel}: invalid JSON (${err.message})`);
    }
  }

  if (pkg.pi && typeof pkg.pi === "object") {
    for (const field of ["extensions", "skills", "prompts", "themes"]) {
      const entries = pkg.pi[field];
      if (!Array.isArray(entries)) {
        continue;
      }
      for (const rel of entries) {
        if (typeof rel !== "string" || rel.startsWith("!") || rel.includes("*")) {
          continue;
        }
        if (!fs.existsSync(path.join(root, rel))) {
          errors.push(`package.json: pi.${field} path missing (${rel})`);
        } else {
          checks.push(`pi:${field}:${rel}`);
        }
      }
    }
    if (pkg.pi.changelogPath && !fs.existsSync(path.join(root, pkg.pi.changelogPath))) {
      errors.push(`package.json: pi.changelogPath missing (${pkg.pi.changelogPath})`);
    }
  }

  for (const rel of MARKETPLACE_MANIFESTS) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      errors.push(`Missing marketplace manifest: ${rel}`);
      continue;
    }
    try {
      const data = JSON.parse(fs.readFileSync(full, "utf8"));
      if (!Array.isArray(data.plugins) || data.plugins.length === 0) {
        errors.push(`${rel}: plugins array is missing or empty`);
      } else {
        const entry = data.plugins.find((p) => p.name === expectedName);
        if (!entry) {
          errors.push(`${rel}: no plugin entry named "${expectedName}"`);
        } else if (entry.version !== expectedVersion) {
          errors.push(`${rel}: entry version "${entry.version}" != "${expectedVersion}"`);
        }
      }
      checks.push(`marketplace:${rel}`);
    } catch (err) {
      errors.push(`${rel}: invalid JSON (${err.message})`);
    }
  }

  const hooksPath = path.join(root, "hooks", "hooks.json");
  if (fs.existsSync(hooksPath)) {
    try {
      const hooks = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
      if (!hooks || typeof hooks.hooks !== "object") {
        errors.push("hooks/hooks.json: missing top-level 'hooks' object");
      } else {
        checks.push("hooks:hooks/hooks.json");
      }
    } catch (err) {
      errors.push(`hooks/hooks.json: invalid JSON (${err.message})`);
    }
  }

  // Optional MCP, JSR, Python, and Rust distribution manifests (validated when present)
  const serverPath = path.join(root, "server.json");
  if (fs.existsSync(serverPath)) {
    try {
      const srv = JSON.parse(fs.readFileSync(serverPath, "utf8"));
      if (srv.version !== expectedVersion) {
        errors.push(`server.json: version "${srv.version}" != "${expectedVersion}"`);
      }
      if (pkg.mcpName && srv.name !== pkg.mcpName) {
        errors.push(`server.json: name "${srv.name}" does not match package.json mcpName "${pkg.mcpName}"`);
      }
      if (typeof srv.description !== "string" || srv.description.trim().length === 0) {
        errors.push("server.json: description is missing or empty");
      } else if (srv.description.length > 100) {
        errors.push(`server.json: description length ${srv.description.length} exceeds MCP Registry 100-char limit`);
      }
      const npmEntry = Array.isArray(srv.packages) ? srv.packages.find((p) => p.registryType === "npm") : null;
      if (npmEntry && npmEntry.version !== expectedVersion) {
        errors.push(`server.json: npm package version "${npmEntry.version}" != "${expectedVersion}"`);
      }
      checks.push("registry:server.json");
    } catch (err) {
      errors.push(`server.json: invalid JSON (${err.message})`);
    }
  }

  const jsrPath = path.join(root, "jsr.json");
  if (fs.existsSync(jsrPath)) {
    try {
      const jsr = JSON.parse(fs.readFileSync(jsrPath, "utf8"));
      if (jsr.version !== expectedVersion) {
        errors.push(`jsr.json: version "${jsr.version}" != "${expectedVersion}"`);
      }
      if (jsr.exports && typeof jsr.exports === "object") {
        for (const [subpath, target] of Object.entries(jsr.exports)) {
          if (typeof target === "string" && !fs.existsSync(path.join(root, target))) {
            errors.push(`jsr.json: export "${subpath}" target missing (${target})`);
          }
        }
      }
      checks.push("registry:jsr.json");
    } catch (err) {
      errors.push(`jsr.json: invalid JSON (${err.message})`);
    }
  }

  for (const wfRel of [".github/workflows/release.yml", ".github/workflows/publish-registries.yml"]) {
    const wfPath = path.join(root, wfRel);
    if (fs.existsSync(wfPath)) {
      const wfText = fs.readFileSync(wfPath, "utf8");
      if (/^\s*-\s*["']?v\*["']?\s*$/m.test(wfText)) {
        errors.push(`${wfRel}: tag trigger "v*" matches floating major tags (use "v*.*.*")`);
      } else {
        checks.push(`workflow:${wfRel}`);
      }
    }
  }

  // Optional community-directory pure-Markdown bundle (plugins/<name>)
  const dirBundleRel = path.join("plugins", expectedName);
  const dirBundleManifest = path.join(root, dirBundleRel, ".claude-plugin", "plugin.json");
  if (fs.existsSync(dirBundleManifest)) {
    try {
      const dirData = JSON.parse(fs.readFileSync(dirBundleManifest, "utf8"));
      if (dirData.name !== expectedName) {
        errors.push(`${dirBundleRel}/.claude-plugin/plugin.json: name "${dirData.name}" does not match package.json "${expectedName}"`);
      }
      if (dirData.version !== expectedVersion) {
        errors.push(`${dirBundleRel}/.claude-plugin/plugin.json: version "${dirData.version}" does not match package.json "${expectedVersion}"`);
      }
      for (const forbidden of ["bin", "hooks", ".mcp.json", "package.json"]) {
        if (fs.existsSync(path.join(root, dirBundleRel, forbidden))) {
          errors.push(`${dirBundleRel}: forbidden entry "${forbidden}" in community directory bundle`);
        }
      }
      checks.push(`claude-directory:plugins/${expectedName}`);
    } catch (err) {
      errors.push(`${dirBundleRel}/.claude-plugin/plugin.json: invalid JSON (${err.message})`);
    }
  }

  const mcpCfgPath = path.join(root, ".mcp.json");
  if (fs.existsSync(mcpCfgPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(mcpCfgPath, "utf8"));
      if (!cfg?.mcpServers || typeof cfg.mcpServers !== "object") {
        errors.push(".mcp.json: missing top-level 'mcpServers' object");
      } else {
        checks.push("mcp:.mcp.json");
      }
    } catch (err) {
      errors.push(`.mcp.json: invalid JSON (${err.message})`);
    }
  }

  const pyprojectPath = path.join(root, "python", "pyproject.toml");
  if (fs.existsSync(pyprojectPath)) {
    const pyText = fs.readFileSync(pyprojectPath, "utf8");
    const m = /^version\s*=\s*"([^"]+)"/m.exec(pyText);
    if (!m || m[1] !== expectedVersion) {
      errors.push(`python/pyproject.toml: version "${m ? m[1] : "missing"}" != "${expectedVersion}"`);
    } else {
      checks.push("registry:python/pyproject.toml");
    }
  }

  const cargoPath = path.join(root, "rust", "Cargo.toml");
  if (fs.existsSync(cargoPath)) {
    const rsText = fs.readFileSync(cargoPath, "utf8");
    const m = /^version\s*=\s*"([^"]+)"/m.exec(rsText);
    if (!m || m[1] !== expectedVersion) {
      errors.push(`rust/Cargo.toml: version "${m ? m[1] : "missing"}" != "${expectedVersion}"`);
    } else {
      checks.push("registry:rust/Cargo.toml");
    }
  }

  const skillsDir = path.join(root, "skills");
  if (!fs.existsSync(skillsDir)) {
    errors.push("Missing skills/ directory");
  } else {
    const entries = fs.readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory());
    if (entries.length === 0) {
      errors.push("skills/ contains no skill directories");
    }
    for (const entry of entries) {
      const skillFile = path.join(skillsDir, entry.name, "SKILL.md");
      if (!fs.existsSync(skillFile)) {
        errors.push(`skills/${entry.name}: missing SKILL.md`);
        continue;
      }
      const content = fs.readFileSync(skillFile, "utf8");
      const lineCount = content.split(/\r?\n/).length;
      if (lineCount > 500) {
        errors.push(`skills/${entry.name}/SKILL.md: ${lineCount} lines exceeds 500-line budget`);
      }
      const parsed = parseFrontmatter(content);
      if (parsed.error) {
        errors.push(`skills/${entry.name}/SKILL.md: ${parsed.error}`);
        continue;
      }
      const { name, description } = parsed.fields;
      if (name !== entry.name) {
        errors.push(`skills/${entry.name}/SKILL.md: frontmatter name "${name}" does not match folder "${entry.name}"`);
      }
      if (!SKILL_NAME_RE.test(name || "")) {
        errors.push(`skills/${entry.name}/SKILL.md: invalid kebab-case name "${name}"`);
      }
      if (!description || !description.startsWith("Use when")) {
        errors.push(`skills/${entry.name}/SKILL.md: description should start with "Use when..."`);
      }
      if (description && description.length > 1024) {
        errors.push(`skills/${entry.name}/SKILL.md: description exceeds 1024 characters`);
      }

      const prose = stripCodeFences(parsed.bodyLines).join("\n");
      let match;
      MD_LINK_RE.lastIndex = 0;
      while ((match = MD_LINK_RE.exec(prose)) !== null) {
        const target = match[1].trim().split("#")[0];
        if (!target || /^(?:https?:|mailto:|#)/i.test(target)) {
          continue;
        }
        const resolved = path.resolve(path.dirname(skillFile), target);
        if (!fs.existsSync(resolved)) {
          errors.push(`skills/${entry.name}/SKILL.md: broken link "${target}"`);
        }
      }
      checks.push(`skill:${entry.name}`);
    }
  }

  return {
    ok: errors.length === 0,
    name: expectedName,
    version: expectedVersion,
    checks,
    errors,
  };
}
