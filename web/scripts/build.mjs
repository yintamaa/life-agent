import {execFileSync} from "node:child_process";
import {cpSync, mkdtempSync, rmSync, statSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {build} from "vite";

// Vite treats # and ? in the absolute source path as URL delimiters.
// Preserve the real output location for Go and keep the copy on this volume.
const web = process.cwd();
const ambiguous = /[#?]/;

function scratchDirectory() {
  const device = statSync(web).dev;
  let parent = dirname(web);
  while (ambiguous.test(parent) && parent !== dirname(parent)) parent = dirname(parent);
  for (const base of new Set([tmpdir(), parent])) {
    if (ambiguous.test(base) || statSync(base, {throwIfNoEntry: false})?.dev !== device) continue;
    try {
      return mkdtempSync(join(base, "moki-web-"));
    } catch (error) {
      if (!["EACCES", "EPERM", "EROFS"].includes(error.code)) throw error;
    }
  }
  throw new Error("请将源码或同一磁盘上的可写临时目录移到不含 # 和 ? 的路径，再重新构建。");
}

async function buildFromCopy() {
  const pnpm = process.env.npm_execpath;
  if (!pnpm) throw new Error("请在 web 目录使用 pnpm build 构建工作台。");
  const scratch = scratchDirectory();
  try {
    const root = join(scratch, "web");
    for (const file of ["index.html", "vite.config.ts", "tsconfig.json", "package.json", "pnpm-lock.yaml",
      "public", "src", "../pkg/pairpanel"]) {
      cpSync(join(web, file), join(root, file), {recursive: true});
    }
    // pnpm can be distributed as a native executable or a Node.js entry.
    const [exe, ...args] = /\.[cm]?js$/i.test(pnpm) ? [process.execPath, pnpm] : [pnpm];
    execFileSync(exe, [...args, "install", "--offline", "--frozen-lockfile", "--ignore-scripts"],
      {cwd: root, stdio: "inherit"});
    await build({root, envDir: web, build: {outDir: join(web, "dist")}});
  } finally {
    rmSync(scratch, {recursive: true, force: true});
  }
}

if (ambiguous.test(web)) await buildFromCopy();
else await build();
