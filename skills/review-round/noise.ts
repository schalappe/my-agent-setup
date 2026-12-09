#!/usr/bin/env bun
// Reviewer noise report for the review-round skill: `bun ~/.agents/skills/review-round/noise.ts <repo>...`.
// Reads every loop under $(git common dir)/review/<branch>/ of each repo, read-only, and prints per loop: rounds,
// how the loop ended, critical/major findings reported, how many the fixer rejected, and pre-existing findings.
// The rejected share is the reviewer's noise as the fixer judged it; the reasons say which instruction to tune.
// `verify min` is the sum of the wall seconds of the checks and scenarios that the verifier ran. It skips carried
// entries (from a round or an earlier attempt), skips a reused verify file (`reused_from`, or an identical copy made
// before that field existed), and includes the archived attempts of each round, so a rerun's time shows. It prints `-`
// when no verify file records seconds.
// Rounds recorded before a field existed count that field as empty.
// It also prints each repo's root REVIEW.md line count (a symlink or missing file prints nothing), flagging one over
// the 60-line cap that /retro keeps it within.

import { lstatSync, statSync } from "node:fs";
import { dirname, relative } from "node:path";
import { $ } from "bun";

type Loop = {
  repo: string;
  branch: string;
  rounds: number;
  status: string;
  majors: number;
  rejected: string[];
  preExisting: number;
  verifySeconds?: number;
};

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

async function loops(repo: string): Promise<Loop[]> {
  const reviewDir = `${(await $`git -C ${repo} rev-parse --path-format=absolute --git-common-dir`.text()).trim()}/review`;
  const byLoop = new Map<string, string[]>();
  if (!statSync(reviewDir, { throwIfNoEntry: false })?.isDirectory()) return []; // no review-round loop ran here yet
  for (const path of new Bun.Glob("**/round-*.json").scanSync({ cwd: reviewDir, dot: true }))
    byLoop.set(dirname(path), [...(byLoop.get(dirname(path)) ?? []), path]);

  const result: Loop[] = [];
  for (const [loopDir, rounds] of byLoop) {
    const loop: Loop = { repo, branch: loopDir, rounds: rounds.length, status: "unfinished", majors: 0, rejected: [], preExisting: 0 };
    const status = Bun.file(`${reviewDir}/${loopDir}/status`);
    if (await status.exists()) loop.status = (await status.text()).trim().split(" ")[0] ?? "unfinished";
    for (const path of rounds) {
      const round = (await Bun.file(`${reviewDir}/${path}`).json()) as Record<string, unknown>;
      loop.majors += asArray(round.majors).length;
      loop.preExisting += asArray(round.pre_existing).length;
      for (const finding of asArray(round.rejected))
        loop.rejected.push(typeof finding === "object" && finding !== null ? String((finding as Record<string, unknown>).reason) : String(finding));
    }
    loop.verifySeconds = await verifySeconds(`${reviewDir}/${loopDir}`);
    result.push(loop);
  }
  return result;
}

async function verifySeconds(dir: string): Promise<number | undefined> {
  const texts = new Set<string>();
  for (const glob of ["verify-*.json", "round-*/verify-attempt-*.json"])
    for (const name of new Bun.Glob(glob).scanSync(dir)) texts.add(await Bun.file(`${dir}/${name}`).text());
  let total: number | undefined;
  for (const text of texts) {
    if (!text.trim()) continue;
    let verify: Record<string, unknown>;
    try {
      verify = JSON.parse(text) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (verify.reused_from !== undefined) continue; // its time is counted in the round that ran it
    for (const entry of [...asArray(verify.checks), ...asArray(verify.scenarios)] as Record<string, unknown>[])
      if (typeof entry.seconds === "number" && entry.carried_from === undefined && entry.carried_from_attempt === undefined) total = (total ?? 0) + entry.seconds;
  }
  return total;
}

const share = (part: number, whole: number) => (whole === 0 ? "-" : `${Math.round((100 * part) / whole)}%`);

const repos = process.argv.slice(2);
if (repos.length === 0) {
  console.error("usage: noise.ts <repo>...");
  process.exit(2);
}
const all = (await Promise.all(repos.map(loops))).flat();
const minutes = (seconds?: number) => (seconds === undefined ? "-" : Math.round(seconds / 60));
console.log("repo\tbranch\trounds\tend\tmajors\trejected\tpre-existing\tverify min");
for (const loop of all)
  console.log(
    [
      relative(process.cwd(), loop.repo) || ".",
      loop.branch,
      loop.rounds,
      loop.status,
      loop.majors,
      `${loop.rejected.length} (${share(loop.rejected.length, loop.majors)})`,
      loop.preExisting,
      minutes(loop.verifySeconds),
    ].join("\t"),
  );

const majors = all.reduce((sum, loop) => sum + loop.majors, 0);
const rejected = all.flatMap((loop) => loop.rejected);
const converged = all.filter((loop) => loop.status === "converged");
const meanRounds = converged.length ? (converged.reduce((sum, loop) => sum + loop.rounds, 0) / converged.length).toFixed(2) : "-";
console.log(`\ntotal: ${all.length} loops, ${majors} critical/major, ${rejected.length} rejected (${share(rejected.length, majors)}), mean rounds to converge ${meanRounds}`);
if (rejected.length) console.log(`rejection reasons:\n${rejected.map((reason) => `- ${reason}`).join("\n")}`);

const REVIEW_MD_CAP = 60;
for (const repo of repos) {
  const root = (await $`git -C ${repo} rev-parse --show-toplevel`.text()).trim();
  const path = `${root}/REVIEW.md`;
  // lstat so a symlinked REVIEW.md is skipped, not followed; a missing file is the common case, not an error.
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
  const text = await Bun.file(path).text();
  const lines = text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  const over = lines > REVIEW_MD_CAP ? ` (over ${REVIEW_MD_CAP}-line cap; run /retro to prune)` : "";
  console.log(`${relative(process.cwd(), repo) || "."}: REVIEW.md ${lines} lines${over}`);
}
