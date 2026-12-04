import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { REPO_SLUG, REPO_URL, TOOL_NAME } from "../constants.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PACKAGE_ROOT = path.resolve(__dirname, "..", "..");

export const HARNESS_TARGETS = Object.freeze({
  agents: {
    name: "Agent Skills Standard (.agents/skills)",
    projectDir: ".agents/skills",
    userDir: () => path.join(os.homedir(), ".agents", "skills"),
    nativeInstall: `npx skills add ${REPO_SLUG}`,
  },
  claude: {
    name: "Claude Code",
    projectDir: ".claude/skills",
    userDir: () => path.join(os.homedir(), ".claude", "skills"),
    nativeInstall: `claude plugin marketplace add ${REPO_SLUG} && claude plugin install ${TOOL_NAME}@${TOOL_NAME}`,
  },
  antigravity: {
    name: "Antigravity",
    projectDir: ".agents/skills",
    userDir: () => path.join(os.homedir(), ".gemini", "config", "skills"),
    nativeInstall: `agy plugin install ${REPO_URL}`,
  },
  cursor: {
    name: "Cursor",
    projectDir: ".cursor/skills",
    userDir: () => path.join(os.homedir(), ".cursor", "skills"),
    nativeInstall: `npx ${TOOL_NAME} install --agent cursor`,
  },
  codex: {
    name: "OpenAI Codex CLI",
    projectDir: ".agents/skills",
    userDir: () => path.join(os.homedir(), ".agents", "skills"),
    nativeInstall: `codex plugin marketplace add ${REPO_SLUG} && codex plugin add ${TOOL_NAME}@${TOOL_NAME}`,
  },
  gemini: {
    name: "Gemini CLI",
    projectDir: ".gemini/skills",
    userDir: () => path.join(os.homedir(), ".gemini", "skills"),
    nativeInstall: `gemini extensions install ${REPO_URL}`,
  },
  opencode: {
    name: "OpenCode",
    projectDir: ".opencode/skills",
    userDir: () => path.join(os.homedir(), ".config", "opencode", "skills"),
    nativeInstall: `npx ${TOOL_NAME} install --agent opencode`,
  },
  copilot: {
    name: "GitHub Copilot",
    projectDir: ".github/skills",
    userDir: () => path.join(os.homedir(), ".copilot", "skills"),
    nativeInstall: `npx ${TOOL_NAME} install --agent copilot`,
  },
  pi: {
    name: "Pi Coding Agent",
    projectDir: ".pi/skills",
    userDir: () => path.join(os.homedir(), ".pi", "agent", "skills"),
    nativeInstall: `pi install npm:${TOOL_NAME}  # or: pi install git:github.com/${REPO_SLUG}`,
  },
});

const VALID_SCOPES = new Set(["project", "user"]);

export function listBundledSkills(packageRoot = PACKAGE_ROOT) {
  const skillsDir = path.join(packageRoot, "skills");
  if (!fs.existsSync(skillsDir)) {
    return [];
  }
  return fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(skillsDir, entry.name, "SKILL.md")))
    .map((entry) => entry.name)
    .sort();
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Copy bundled rust-convert skills into the selected harness skills directory.
 * Never edits unrelated user configs, shell profiles, or global AGENTS.md files.
 */
export function installSkills(options = {}) {
  const {
    agents = ["agents"],
    scope = "project",
    cwd = process.cwd(),
    dryRun = false,
    packageRoot = PACKAGE_ROOT,
  } = options;

  if (!VALID_SCOPES.has(scope)) {
    throw new Error(`Invalid scope "${scope}". Expected "project" or "user".`);
  }

  const resolvedAgents = agents.includes("all") ? Object.keys(HARNESS_TARGETS) : agents;
  const skillNames = listBundledSkills(packageRoot);
  if (skillNames.length === 0) {
    throw new Error(`No bundled skills found under ${path.join(packageRoot, "skills")}`);
  }

  const actions = [];
  const seenDestinations = new Set();

  for (const agentKey of resolvedAgents) {
    if (!Object.hasOwn(HARNESS_TARGETS, agentKey)) {
      throw new Error(`Unknown agent harness "${agentKey}". Supported: ${Object.keys(HARNESS_TARGETS).join(", ")}, all`);
    }
    const target = HARNESS_TARGETS[agentKey];

    const baseDest = scope === "user"
      ? target.userDir()
      : path.resolve(cwd, target.projectDir);

    if (seenDestinations.has(baseDest)) {
      continue;
    }
    seenDestinations.add(baseDest);

    for (const skill of skillNames) {
      const srcDir = path.join(packageRoot, "skills", skill);
      const destDir = path.join(baseDest, skill);
      actions.push({ agent: agentKey, skill, srcDir, destDir, dryRun });
      if (!dryRun) {
        copyDirRecursive(srcDir, destDir);
      }
    }
  }

  return { scope, skills: skillNames, actions };
}
