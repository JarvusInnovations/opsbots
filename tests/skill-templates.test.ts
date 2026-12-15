import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const T = join(import.meta.dir, "..", "skills", "opsbot-core", "templates");
const read = (rel: string) => readFileSync(join(T, rel), "utf8");

describe("the skill and spec templates (specs/architecture.md, Skills and specs)", () => {
  test("SKILL.md has frontmatter with name and description, a step that loads its reference, Gates and Not defined", () => {
    const s = read("skill/SKILL.md");
    const fm = /^---\n([\s\S]*?)\n---\n/.exec(s);
    expect(fm).not.toBeNull();
    expect(fm![1]).toMatch(/^name: /m);
    expect(fm![1]).toMatch(/^description: /m);
    const workflow = s.slice(s.indexOf("## The workflow"), s.indexOf("## Gates"));
    expect(workflow).toMatch(/^\d+\. .*load `references\/criteria\.md`/m);
    expect(s).toMatch(/^## Gates$/m);
    expect(s).toMatch(/^## Not defined$/m);
    expect(s.slice(s.indexOf("## Not defined"))).toContain("not defined");
    expect(existsSync(join(T, "skill", "references", "criteria.md"))).toBe(true);
  });

  test("every reference the skill template ships is named by a step", () => {
    const s = read("skill/SKILL.md");
    expect(read("skill/references/criteria.md")).toContain("step 2");
    expect(s).toContain("references/criteria.md");
  });

  test("the spec template links to the skill and holds the constant parts, with no steps", () => {
    const s = read("specs/skill.md");
    expect(s).toMatch(/\]\(\.\.\/\.\.\/\.claude\/skills\/[^)]+\/SKILL\.md\)/);
    for (const h of ["Place in the system", "Scope", "Constraints and gates", "What it must cover", "How it is written", "How it is used and updated"]) {
      expect(s).toMatch(new RegExp(`^## ${h}$`, "m"));
    }
    expect(s).not.toMatch(/^## (Steps|The workflow|Procedure)/m);
    expect(s).not.toMatch(/^\d+\. /m);
  });

  test("the routine template names the skill it runs and lists no steps", () => {
    const s = read("routines/weekly-backup-check.md");
    const body = s.split("+++")[2]!.split("<!--")[0]!;
    expect(body).toMatch(/Load the `[a-z0-9-]+` skill \(`\.claude\/skills\/[a-z0-9-]+\/SKILL\.md`\)/);
    expect(body).not.toMatch(/^\s*(- |\d+\. )/m);
  });

  test("the CLAUDE.md section names the rule in a few lines", () => {
    const s = read("claude/skills-and-specs.md");
    expect(s).toMatch(/^## Skills and specs$/m);
    const lines = s.trim().split("\n").filter((l) => l.trim() && !l.startsWith("#"));
    expect(lines.length).toBeLessThanOrEqual(4);
  });
});
