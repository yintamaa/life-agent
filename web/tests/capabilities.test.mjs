import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readdirSync } from "node:fs";
import { build } from "vite";
import { lessonMarkdown } from "../src/packages/goal/lesson.ts";

const packages = new URL("../src/packages/", import.meta.url);
for (const directory of readdirSync(packages, { withFileTypes: true })) {
  if (!directory.isDirectory()) continue;
  const name = directory.name;
  test(`${name} bundles without host modules or styles`, async () => {
    const root = fileURLToPath(new URL(`${name}/`, packages));
    const entry = readdirSync(root).find(file => /^index\.tsx?$/.test(file));
    assert.ok(entry, `${name} needs an index.ts or index.tsx entry`);
    const [bundle] = await build({
      root, configFile: false, logLevel: "error", esbuild: { jsx: "automatic" },
      build: {
        write: false, cssCodeSplit: true, lib: {
          entry: name === "composer" ? { composer: root + entry, stop: root + "TurnStop.tsx", styles: root + "composer.css" } : root + entry,
          formats: ["es"], fileName: name,
        },
        rollupOptions: { external: [
          "react", "react/jsx-runtime", "lucide-react", "marked",
          "@life-agent/language", "@life-agent/language/locale",
        ] },
      },
    });
    if (readdirSync(root).some(file => file.endsWith(".css"))) {
      assert.ok(bundle.output.some(file => file.fileName.endsWith(".css")));
    }
    for (const chunk of bundle.output.filter(file => file.type === "chunk")) {
      for (const id of Object.keys(chunk.modules)) assert.ok(id.startsWith(root), id);
    }
  });
}

test("lesson export includes the target, steps and evidence", () => {
  const markdown = lessonMarkdown({ id: "X/01", target: "目标", lesson: "步骤甲", evidence: "验证乙" });
  assert.match(markdown, /name: goal-x01\n/);
  assert.match(markdown, /目标.*步骤甲.*验证乙/s);
});
