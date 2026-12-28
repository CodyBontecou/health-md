import { lstat, readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

export const componentRecursiveRoots = Object.freeze([
  "src", "static", "demo", "demo-site", "fixtures", "qualification/v1", "scripts", "test", "e2e", "docs", "dist",
]);
export const componentRootFiles = Object.freeze([
  ".env.example", ".gitignore", "AGENTS.md", "LICENSE", "Makefile", "README.md", "package.json", "package-lock.json",
  "playwright.config.ts", "tsconfig.json", "vitest.config.ts", "wrangler.toml",
]);
export const repositoryRecursiveRoots = Object.freeze([
  "docs/product/practice",
  "apps/apple/HealthMd/Shared/Practice",
  "apps/apple/HealthMdTests/Practice",
  "apps/android/app/src/main/java/com/healthmd/domain/practice",
  "apps/android/app/src/test/java/com/healthmd/domain/practice",
]);
export const repositoryFiles = Object.freeze([
  "AGENTS.md", "docs/architecture/adr-0003-practice-clinical-boundary.md", "docs/features/clinician-report-v1.md", ".github/workflows/practice-ci.yml", ".github/workflows/ci.yml", "scripts/ci/practice.sh", "scripts/ci/run.py",
  "apps/android/app/build.gradle.kts", "apps/apple/HealthMd.xcodeproj/project.pbxproj",
]);
export const ignoredDirectoryNames = Object.freeze(new Set([
  "node_modules", ".wrangler", "coverage", "playwright-report", "test-results", "generated",
]));
export const reviewedBinarySha256 = Object.freeze(new Map([
  ["apps/practice/demo/brand/clinician-report.webp", "97fc42ee107b0e4c2eb1f2cc97d0c6199a83fdebd26455388a985eb9221ec187"],
  ["apps/practice/demo/brand/icon-180.png", "2d544b30d6e416e42ec4abd5e553d6dc5c0279a634c21e39fb001458d46cc4bb"],
  ["apps/practice/demo/brand/icon-32.png", "941befdb01fa357cb596c4d3244dd5301d105219aa0ea9776b64d55c46656c0d"],
  ["apps/practice/demo/brand/mark.png", "e9e508fa208c94b55e6ba6952f6fbdc1ffa9dad4b4ab72b732f3918d8d2dae9c"],
  ["apps/practice/demo/brand/google-play.png", "f72611e2df8e88204009fd896d05d5e8e83c77009c63943bbffa169559934849"],
  ["apps/practice/demo/brand/share.png", "c1bd633313111ad567cbe5861474b6126adff4ec97af7e3e7c402a99d95c2345"],
  ["apps/practice/demo/fonts/atkinson-next-ext.woff2", "1737c04f5f04aed14bca3a97e5833cc6202b248c612e72880fc2388a47cc2827"],
  ["apps/practice/demo/fonts/atkinson-next.woff2", "0a86f2809c02d36f64c82fb06bab8feb83f7148d6debfcc1d173617d8f537c5d"],
  ["docs/product/practice/fixtures/synthetic-ingest-test-v1.pdf", "53b5033914f2a451e094bc6432f5bebbfeb75aca51d914f2a6e2afb87ff5aebc"],
]));

async function filesUnder(directory, options = {}) {
  const output = [];
  try {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) { output.push({ path, symbolicLink: true }); continue; }
      if (entry.isDirectory()) {
        if (ignoredDirectoryNames.has(entry.name) || options.skipGenerated && entry.name === "generated") continue;
        output.push(...await filesUnder(path, options));
      } else if (entry.isFile()) output.push({ path, symbolicLink: false });
    }
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  return output;
}

export async function syntheticBoundaryFiles(componentRoot, repositoryRoot, options = {}) {
  const entries = [];
  for (const directory of componentRecursiveRoots) {
    if (directory === "dist" && options.includeDist === false) continue;
    entries.push(...await filesUnder(resolve(componentRoot, directory), { skipGenerated: directory === "qualification/v1" }));
  }
  for (const file of componentRootFiles) {
    const path = resolve(componentRoot, file);
    try { const metadata = await lstat(path); entries.push({ path, symbolicLink: metadata.isSymbolicLink() }); }
    catch (error) { if (error.code !== "ENOENT") throw error; else throw new Error(`Synthetic boundary manifest is missing required component file ${file}`); }
  }
  for (const directory of repositoryRecursiveRoots) entries.push(...await filesUnder(resolve(repositoryRoot, directory)));
  for (const file of repositoryFiles) {
    const path = resolve(repositoryRoot, file);
    try { const metadata = await lstat(path); entries.push({ path, symbolicLink: metadata.isSymbolicLink() }); }
    catch (error) { if (error.code !== "ENOENT") throw error; else throw new Error(`Synthetic boundary manifest is missing required repository file ${file}`); }
  }
  const unique = new Map();
  for (const entry of entries) {
    const display = relative(repositoryRoot, entry.path).replaceAll("\\", "/");
    unique.set(display, { ...entry, display });
  }
  return [...unique.values()].sort((a, b) => a.display.localeCompare(b.display));
}
