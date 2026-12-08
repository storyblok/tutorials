// Seeds an empty Storyblok space with the demo shop in `snapshot/` and the
// content debt Debbie should find. Log in with `storyblok login` first, in the
// region of the target space, then run: node seed/seed.ts -- <space-id>

import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SOURCE = "296484495414277"; // The space `snapshot/` was pulled from
const CLI = ["-y", "storyblok@4.29.0"];

const target = process.argv[3];
if (!target || !/^\d+$/.test(target) || target === SOURCE) {
  console.error("Usage: npm run seed -- <id of an empty space>");
  process.exit(1);
}

// The CLI writes manifests next to the files it pushes, so each run works on a
// fresh copy and leaves `snapshot/` untouched
const work = mkdtempSync(join(tmpdir(), "storyblok-seed-"));
cpSync(join(import.meta.dirname, "snapshot"), work, { recursive: true });
const componentsDir = join(work, "components", SOURCE);
const storiesDir = join(work, "stories", SOURCE);

const storyblok = (...args: string[]) =>
  execFileSync("npx", [...CLI, "--path", work, ...args], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
  });

const push = (...args: string[]) => {
  console.log(`\n> storyblok ${args.join(" ")}`);
  process.stdout.write(storyblok(...args, "--from", SOURCE, "--space", target));
  checkReport(args[0]);
};

// A push exits with 0 even when single stories fail, so read its report
function checkReport(command: string) {
  const dir = join(work, "reports", target);
  if (!existsSync(dir)) {
    return; // Not every command writes a report
  }
  const latest = readdirSync(dir)
    .filter((file) => file.startsWith(`storyblok-${command}-push-`))
    .sort()
    .at(-1);
  if (!latest) {
    return; // Not every command writes a report
  }
  const report = JSON.parse(readFileSync(join(dir, latest), "utf8"));
  const failed = Object.values<{ failed?: number }>(report.summary ?? {}).some(
    (result) => result.failed,
  );
  if (report.status !== "SUCCESS" || failed) {
    throw new Error(`${command} push failed, see ${join(dir, latest)}`);
  }
}

const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file: string, data: unknown) =>
  writeFileSync(file, JSON.stringify(data, null, 2));

// The script deletes nothing, but it overwrites stories and components with
// the same names, so it only runs on a new space. Those come with a `home`
// story, which the push replaces
const existing = storyblok(
  "stories",
  "find",
  "--space",
  target,
  "--skip-content",
  "--limit",
  "2",
)
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line).full_slug);
if (existing.some((slug) => slug !== "home")) {
  console.error(`Space ${target} already has stories. Use a new, empty space.`);
  process.exit(1);
}

// 1. Copy the shop: schema first, then assets, so the story push can point the
//    content at the new asset URLs. Without --publish, each story keeps the
//    state in its file, which leaves `tsunami-in-a-box-9000-water-cannon`
//    unpublished
push("components", "push", "--separate-files");
push("assets", "push");
push("stories", "push");

// 2. Incomplete paperwork: the two products without a shipping note can only
//    be saved while the field is optional, so it becomes required afterwards
const productFile = join(componentsDir, "product.json");
const product = readJson(productFile);
product.schema.shipping_note.required = true;
writeJson(productFile, product);
push("components", "push", "product", "--separate-files");

// 3. Pending transaction: the story is published, then changed and saved
//    without publishing. Only its file is pushed; the manifest from step 1
//    maps it to the story that already exists
const canary = readdirSync(storiesDir).find((file) =>
  file.startsWith("sniffington-canary-classic-gas-detector_"),
)!;
for (const file of readdirSync(storiesDir)) {
  if (file.endsWith(".json") && file !== canary) {
    rmSync(join(storiesDir, file));
  }
}
const story = readJson(join(storiesDir, canary));
story.content.tagline =
  "Sings while the air is safe. Stops when it isn’t. Now with 20% more chirp.";
story.unpublished_changes = true;
writeJson(join(storiesDir, canary), story);
push("stories", "push");

rmSync(work, { recursive: true });
console.log(
  `\nSeeded space ${target}. seed/README.md lists what Debbie should find.`,
);
