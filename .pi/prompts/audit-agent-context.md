---
description: Audit agent-facing text and test what earns its context window
---
Audit all unstructured agent-facing text in this repo (AGENTS.md, skills, architecture/spec markdown docs) and replace as much of it as possible with executable code, types, lints, and tests. Then prove empirically what text actually earns its context window.

```mermaid
flowchart TD
    inventory["Inventory files, sizes, and claims"] --> classify{"What kind of claim is this?"}
    classify -->|Restates code or types| remove["Delete redundant prose"]
    classify -->|Mechanically enforceable| enforce["Add and verify a check, then delete the prose"]
    classify -->|Requires judgment| candidate["Keep concise text as a candidate"]
    remove --> prepare["Select tasks and pre-register the rubric and prune rule"]
    enforce --> prepare
    candidate --> prepare
    prepare --> full["A: Full instructions and skills"]
    prepare --> domain["B: Domain-only instructions"]
    prepare --> minimal["C: Minimal root instructions only"]
    full --> run["Run three isolated replicates per condition"]
    domain --> run
    minimal --> run
    run --> audit["Audit what was loaded and what was opened"]
    audit --> grade["Grade anonymized diffs and build artifacts with a judge and automated probes"]
    grade --> prune["Apply the rule and delete excluded text"]
    prune --> report["Report scores and turn recurring failures into checks"]
```

1. Inventory: list every doc, rule, and skill file, its byte size, and classify each claim into:
   - Restates code or types (delete)
   - Mechanically enforceable (convert into a linter, compiler check, typed API, or test, then delete the prose)
   - Irreducible judgment call (candidate to keep, only if concise)

2. Prune and enforce: move enforceable rules into CI/lints/tests first, delete the dead prose, and shrink root instructions to only what automated checks cannot catch.

3. Run a blinded ablation eval before keeping any remaining instructions/skills:
   - Pick 1 to 2 representative real tasks from this repo with an objective rubric and stress tests.
   - Pre-register a prune rule before running (for example: drop the larger text set unless its median beats the smaller set by at least 2 points).
   - Run 3 fresh isolated replicates per condition on clean commits that differ ONLY in the text under test:
     - A: full current instructions/skills
     - B: domain-only instructions
     - C: minimal root instructions only (0 skills/extra docs)
   - Audit transcripts for leaks (verify which files were actually opened vs just sitting in the system prompt).
   - Grade blinded diffs + built artifacts only (strip branch names, SHAs, and notes) using a separate judge model + automated probe tests.

4. Report the scorecard, which docs/skills were never opened, where extra text hurt or helped, and delete everything that fails the pre-registered prune rule. Turn any recurring failure modes into tests or lints, not new prose.
