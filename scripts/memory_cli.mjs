import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  deleteMemory,
  ensureGlobalStore,
  expandHome,
  getMemoryStatus,
  readMemory,
  searchMemory,
  syncStore,
  todayIsoDate,
  writeMemory,
} from "./memory_core.mjs";

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function runSelftest() {
  const prevEnvDir = process.env.TRANSPARENT_MEMORY_DIR;
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tm-selftest-"));
  const memDir = path.join(tempRoot, "memory");
  const wsDir = path.join(tempRoot, "workspace");
  fs.mkdirSync(memDir, { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });

  process.env.TRANSPARENT_MEMORY_DIR = memDir;

  const passed = [];
  const check = (name, fn) => {
    fn();
    passed.push(name);
  };

  try {
    // Seed MEMORY.md with PINNED section to verify preservation
    const pinnedMarker = "CUSTOM_PINNED_LINE_DO_NOT_OVERWRITE";
    fs.writeFileSync(
      path.join(memDir, "MEMORY.md"),
      [
        "# Global Memory",
        "",
        "<!-- PINNED:START -->",
        `## Pinned`,
        `- ${pinnedMarker}`,
        "<!-- PINNED:END -->",
        "",
        "<!-- INDEX:START -->",
        "<!-- INDEX:END -->",
        "",
      ].join("\n"),
      "utf8"
    );

    // Seed test documents
    writeMemory({
      targetPath: "network.md",
      mode: "upsert",
      title: "网络超时处理",
      summary: "HTTP 请求超时与重试策略",
      tags: ["network", "debugging"],
      content: [
        "# 网络超时处理",
        "",
        "## 超时配置",
        "- 默认请求超时时间为 30 秒，遇到重试退避时参考 [[preferences]]。",
        "- 使用 Node.js `DatabaseSync` 存储本地缓存。",
      ].join("\n"),
    });

    writeMemory({
      targetPath: "preferences.md",
      mode: "upsert",
      title: "用户偏好",
      summary: "透明文件存储与中文偏好",
      tags: ["preferences"],
      content: [
        "# 用户偏好",
        "",
        "## 存储偏好",
        "- 偏好使用透明文件管理本地记忆，避免黑盒。",
        "- 子对话分流由 worker-autosplit 插件管理，详见 [[network]]。",
      ].join("\n"),
    });

    // 1. 2-char Chinese search ("超时", "偏好")
    check("1. 2-char Chinese search ('超时', '偏好')", () => {
      const resTimeout = searchMemory({ query: "超时" });
      assert.ok(resTimeout.results.some((r) => r.path === "network.md"), "Expected network.md for '超时'");
      const resPref = searchMemory({ query: "偏好" });
      assert.ok(resPref.results.some((r) => r.path === "preferences.md"), "Expected preferences.md for '偏好'");
    });

    // 2. Multi-char Chinese search ("透明文件")
    check("2. Multi-char Chinese search ('透明文件')", () => {
      const res = searchMemory({ query: "透明文件" });
      assert.ok(res.results.length > 0 && res.results[0].path === "preferences.md", "Expected preferences.md first for '透明文件'");
    });

    // 3. English/code search ("DatabaseSync", "autosplit")
    check("3. English/code search ('DatabaseSync', 'autosplit')", () => {
      const resDb = searchMemory({ query: "DatabaseSync" });
      assert.ok(resDb.results.some((r) => r.path === "network.md"), "Expected network.md for 'DatabaseSync'");
      const resAuto = searchMemory({ query: "autosplit" });
      assert.ok(resAuto.results.some((r) => r.path === "preferences.md"), "Expected preferences.md for 'autosplit'");
    });

    // 4. [[wikilinks]] outlinks & backlinks
    check("4. [[wikilinks]] outlinks & backlinks", () => {
      const netDoc = readMemory({ targetPath: "network" });
      assert.ok(netDoc.outlinks.includes("preferences"), "network.md should outlink preferences");
      assert.ok(netDoc.backlinks.includes("preferences.md"), "network.md should have backlink from preferences.md");
    });

    // 5. upsert, append, and replace_section modes
    check("5. upsert, append, and replace_section modes", () => {
      writeMemory({
        targetPath: "modes-test.md",
        mode: "upsert",
        title: "Modes Test",
        summary: "Test write modes",
        tags: ["test"],
        content: "# Modes Test\n\n## Alpha\nInitial alpha.",
      });
      writeMemory({
        targetPath: "modes-test.md",
        mode: "append",
        section: "Alpha",
        content: "Appended line.",
      });
      let doc = readMemory({ targetPath: "modes-test.md" });
      assert.ok(doc.content.includes("Initial alpha.") && doc.content.includes("Appended line."), "append failed");

      writeMemory({
        targetPath: "modes-test.md",
        mode: "replace_section",
        section: "Alpha",
        content: "Replaced alpha body.",
      });
      doc = readMemory({ targetPath: "modes-test.md" });
      assert.ok(!doc.content.includes("Initial alpha.") && doc.content.includes("Replaced alpha body."), "replace_section failed");
    });

    // 6. External .md file edit incremental re-sync
    check("6. External .md file edit incremental re-sync", () => {
      const extPath = path.join(memDir, "external-edit.md");
      fs.writeFileSync(
        extPath,
        `---\ntitle: External Note\nsummary: Created outside API\ntags: [external]\nupdated: ${todayIsoDate()}\n---\n\n# External Note\nUniqueTokenOmega\n`,
        "utf8"
      );
      const syncInfo = syncStore(memDir);
      assert.equal(syncInfo.added, 1, "Expected 1 added file during incremental sync");
      const res = searchMemory({ query: "UniqueTokenOmega" });
      assert.ok(res.results.some((r) => r.path === "external-edit.md"), "External file should be searchable");
    });

    // 7. MEMORY.md PINNED preservation + deletion protection
    check("7. MEMORY.md PINNED preservation & deletion protection", () => {
      const memDoc = readMemory({ targetPath: "MEMORY.md" });
      assert.ok(memDoc.content.includes(pinnedMarker), "PINNED block must be preserved");
      assert.ok(memDoc.content.includes("[[network]]"), "INDEX block should include [[network]]");
      assert.throws(() => deleteMemory({ targetPath: "MEMORY.md" }), /protected|MEMORY\.md/i);
    });

    // 8. Path traversal rejection
    check("8. Path traversal rejection ('../secret.md')", () => {
      assert.throws(() => readMemory({ targetPath: "../secret.md" }), /Invalid memory path|traversal/i);
      assert.throws(() => writeMemory({ targetPath: "../secret.md", content: "bad" }), /Invalid memory path|traversal/i);
      assert.throws(() => deleteMemory({ targetPath: "..\\secret.md" }), /Invalid memory path|traversal/i);
    });

    // 9. Secret-leak rejection
    check("9. Secret-leak rejection", () => {
      const fakeSecrets = [
        `token ${["sk", "1234567890abcdef1234567890"].join("-")}`,
        `pat ${["ghp", "1234567890abcdef1234567890abcdef1234"].join("_")}`,
        `google ${["AIza", "SyDummyKeyValue1234567890abcdefghijk"].join("")}`,
        [
          ["-----BEGIN ", "RSA PRIVATE KEY-----"].join(""),
          "MIIE...",
          ["-----END ", "RSA PRIVATE KEY-----"].join(""),
        ].join("\n"),
      ];
      for (const secretText of fakeSecrets) {
        assert.throws(
          () => writeMemory({ targetPath: "leak.md", mode: "upsert", content: secretText }),
          /secret/i
        );
      }
    });

    // 10. Workspace memory scope isolation
    check("10. Workspace memory scope isolation", () => {
      const wsMemDir = path.join(wsDir, ".agents", "memory");
      assert.equal(fs.existsSync(wsMemDir), false, "Workspace memory dir should not exist before write");
      writeMemory({
        targetPath: "local-decision.md",
        mode: "upsert",
        scope: "workspace",
        workspacePath: wsDir,
        content: "# Local Decision\nWorkspaceOnlyMarker",
      });
      assert.equal(fs.existsSync(wsMemDir), true, "Workspace memory dir should exist after workspace write");
      const res = searchMemory({ query: "WorkspaceOnlyMarker", scope: "all", workspacePath: wsDir });
      assert.ok(res.results.some((r) => r.scope === "workspace" && r.path === "local-decision.md"));
    });

    // 11. expandHome resolution
    check("11. expandHome('~/.gemini/memory') resolution", () => {
      const expected = path.join(os.homedir(), ".gemini", "memory");
      assert.equal(expandHome("~/.gemini/memory"), expected);
      assert.equal(expandHome("~\\.gemini\\memory"), expected);
      assert.equal(expandHome("~"), os.homedir());
    });

    // 12. Fresh empty temp dir auto-bootstraps .gitignore + MEMORY.md without overwriting existing content
    check("12. Global store auto-bootstrap without overwriting", () => {
      const freshDir = path.join(tempRoot, "fresh-global-store");
      assert.equal(fs.existsSync(freshDir), false);
      process.env.TRANSPARENT_MEMORY_DIR = freshDir;
      try {
        const status = getMemoryStatus({ scope: "global" });
        assert.equal(status.stores[0].exists, true);

        const giPath = path.join(freshDir, ".gitignore");
        const memMdPath = path.join(freshDir, "MEMORY.md");
        assert.equal(fs.existsSync(giPath), true, ".gitignore should be auto-created");
        assert.equal(fs.existsSync(memMdPath), true, "MEMORY.md should be auto-created");

        const giText = fs.readFileSync(giPath, "utf8");
        assert.ok(giText.includes(".index/") && giText.includes("*.sqlite*"));

        const memText = fs.readFileSync(memMdPath, "utf8");
        assert.ok(memText.includes("<!-- PINNED:START -->") && memText.includes("<!-- PINNED:END -->"));
        assert.ok(memText.includes("<!-- INDEX:START -->") && memText.includes("<!-- INDEX:END -->"));

        // Modify both files and re-run ensureGlobalStore to verify non-destructive behavior
        const customGi = `${giText}# custom-keep\n`;
        const customMem = memText.replace(
          "<!-- PINNED:END -->",
          "- Keep custom pinned note\n<!-- PINNED:END -->"
        );
        fs.writeFileSync(giPath, customGi, "utf8");
        fs.writeFileSync(memMdPath, customMem, "utf8");

        const second = ensureGlobalStore(freshDir);
        assert.equal(second.createdGitignore, false);
        assert.equal(second.createdMemoryMd, false);
        assert.equal(fs.readFileSync(giPath, "utf8"), customGi, ".gitignore must not be overwritten");
        assert.equal(fs.readFileSync(memMdPath, "utf8"), customMem, "MEMORY.md must not be overwritten");
      } finally {
        process.env.TRANSPARENT_MEMORY_DIR = memDir;
      }
    });

    console.log(JSON.stringify({ ok: true, passedCount: passed.length, passed }, null, 2));
  } finally {
    if (prevEnvDir === undefined) {
      delete process.env.TRANSPARENT_MEMORY_DIR;
    } else {
      process.env.TRANSPARENT_MEMORY_DIR = prevEnvDir;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];

  switch (cmd) {
    case "selftest": {
      runSelftest();
      break;
    }
    case "status": {
      const res = getMemoryStatus({
        reindex: Boolean(flags.reindex),
        scope: flags.scope || "all",
        workspacePath: flags.workspace,
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case "search": {
      const query = positional.slice(1).join(" ") || (typeof flags.query === "string" ? flags.query : "");
      const res = searchMemory({
        query,
        scope: flags.scope || "all",
        workspacePath: flags.workspace,
        tags: flags.tags,
        limit: flags.limit ? Number(flags.limit) : 8,
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case "read": {
      const targetPath = positional[1] || flags.path;
      const res = readMemory({
        targetPath,
        scope: flags.scope || "global",
        workspacePath: flags.workspace,
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case "write": {
      const targetPath = positional[1] || flags.path;
      const res = writeMemory({
        targetPath,
        content: typeof flags.content === "string" ? flags.content : "",
        mode: flags.mode || "append",
        title: typeof flags.title === "string" ? flags.title : undefined,
        summary: typeof flags.summary === "string" ? flags.summary : undefined,
        tags: flags.tags,
        section: typeof flags.section === "string" ? flags.section : undefined,
        scope: flags.scope || "global",
        workspacePath: flags.workspace,
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case "delete": {
      const targetPath = positional[1] || flags.path;
      const res = deleteMemory({
        targetPath,
        section: typeof flags.section === "string" ? flags.section : undefined,
        scope: flags.scope || "global",
        workspacePath: flags.workspace,
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    default: {
      console.error(
        [
          "Usage:",
          "  memory_cli.mjs status [--reindex] [--scope all|global|workspace] [--workspace <dir>]",
          "  memory_cli.mjs search <query> [--scope ...] [--tags a,b] [--limit N] [--workspace <dir>]",
          "  memory_cli.mjs read <path> [--scope global|workspace] [--workspace <dir>]",
          "  memory_cli.mjs write <path> --content <text> [--mode upsert|append|replace_section] [--title ...] [--summary ...] [--tags a,b] [--section ...] [--scope ...] [--workspace ...]",
          "  memory_cli.mjs delete <path> [--section ...] [--scope ...] [--workspace <dir>]",
          "  memory_cli.mjs selftest",
        ].join("\n")
      );
      process.exit(1);
    }
  }
}

try {
  main();
} catch (err) {
  console.error(`Error: ${err?.message || String(err)}`);
  process.exit(1);
}
