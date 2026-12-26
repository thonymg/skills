#!/usr/bin/env python3
import argparse
import os
import re
import sys

import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKILLS = os.path.join(ROOT, "skills")

TOOLS = ("search_graph|trace_path|detect_changes|index_status|get_code_snippet|"
         "query_graph|get_architecture|list_projects|index_repository|manage_adr|"
         "check_index_coverage|get_graph_schema|search_code|ingest_traces|delete_project")
LAZY = "trace_path|query_graph|detect_changes|get_architecture|get_graph_schema"


def md_files(skill_dir):
    for base, _, names in os.walk(skill_dir):
        for n in names:
            if n.endswith(".md"):
                yield os.path.join(base, n)


def check(skill, skill_dir, max_description):
    problems = []
    skill_md = os.path.join(skill_dir, "SKILL.md")
    src = open(skill_md).read()

    match = re.match(r"---\n(.*?)\n---\n", src, re.S)
    if not match:
        return [f"{skill}: no YAML frontmatter"]
    try:
        front = yaml.safe_load(match.group(1))
    except yaml.YAMLError as exc:
        return [f"{skill}: frontmatter is not valid YAML ({exc.__class__.__name__})"]

    extra = set(front) - {"name", "description"}
    if extra:
        problems.append(
            f"{skill}: unexpected frontmatter keys {sorted(extra)} — a wrapped "
            f"description line starting 'Word: ' parses as a key")
    if front.get("name") != skill:
        problems.append(f"{skill}: frontmatter name is {front.get('name')!r}, folder is {skill!r}")

    description = front.get("description") or ""
    if len(description) > max_description:
        problems.append(
            f"{skill}: description is {len(description)} chars, budget {max_description} "
            f"— it loads in every session")

    body = src[match.end():]
    for target in set(re.findall(r"\]\((?!https?:)([^)#]+)\)", body)):
        if not os.path.exists(os.path.join(skill_dir, target)):
            problems.append(f"{skill}: broken link {target}")

    references = os.path.join(skill_dir, "references")
    if os.path.isdir(references):
        mentioned = "\n".join(open(p).read() for p in md_files(skill_dir))
        for name in sorted(os.listdir(references)):
            if name.endswith(".md") and f"references/{name}" not in mentioned:
                problems.append(f"{skill}: references/{name} is orphaned — nothing ever loads it")

    for path in md_files(skill_dir):
        hit = re.search(rf"(?<!\.claude/)(?<!\.agents/)\bskills/{re.escape(skill)}/\S+",
                        open(path).read())
        if hit:
            rel = os.path.relpath(path, ROOT)
            problems.append(
                f"{skill}: {rel} hardcodes {hit.group(0)!r} — only correct inside this repo, use <skill-dir>/")

    bodies = {p: open(p).read() for p in md_files(skill_dir)}
    if any(re.search(rf"`({TOOLS})\b", t) for t in bodies.values()):
        if "mcp__codebase-memory-mcp__" not in src or "cbm_" not in src:
            problems.append(f"{skill}: names MCP tools, SKILL.md missing a harness prefix note")
        elif (any(re.search(rf"`({LAZY})\b", t) for t in bodies.values())
              and "cbm_search_tools" not in src):
            problems.append(f"{skill}: uses a lazy tool, SKILL.md missing the cbm_search_tools note")

    problems += check_quick_reference(skill, skill_dir, src)
    problems += check_scripts_tested(skill, skill_dir)
    return problems


def check_quick_reference(skill, skill_dir, src):
    vocab_dir = os.path.join(skill_dir, "vocabulary")
    section = re.search(r"^## QUICK REFERENCE.*?\n(.*?)(?=^## )", src, re.S | re.M)
    if not os.path.isdir(vocab_dir) or not section:
        return []
    known = set()
    for name in os.listdir(vocab_dir):
        if name.endswith(".md"):
            known |= {w.lower() for w in re.findall(r"^\|\s*`([A-Za-z][A-Za-z0-9_]*)`",
                                                    open(os.path.join(vocab_dir, name)).read(), re.M)}
    missing = []
    for label, words in re.findall(r"^\|\s*\*\*(.+?)\*\*\s*\|(.+?)\|\s*$", section.group(1), re.M):
        if label.startswith("Connectors"):
            continue
        missing += [w for w in (x.strip() for x in words.split(",")) if w and w.lower() not in known]
    return [f"{skill}: QUICK REFERENCE words missing from vocabulary/*.md: {', '.join(missing)}"] if missing else []


def check_scripts_tested(skill, skill_dir):
    if not any(os.path.isdir(os.path.join(skill_dir, d)) for d in ("scripts", "linter")):
        return []
    tests_dir = os.path.join(ROOT, "tests")
    marker = f"skills/{skill}"
    for name in os.listdir(tests_dir):
        if name.endswith(".sh") and marker in open(os.path.join(tests_dir, name)).read():
            return []
    return [f"{skill}: ships scripts but no tests/*.sh references {marker}"]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--max-description", type=int, default=600)
    args = parser.parse_args()

    problems = []
    for skill in sorted(os.listdir(SKILLS)):
        skill_dir = os.path.join(SKILLS, skill)
        if os.path.isfile(os.path.join(skill_dir, "SKILL.md")):
            problems += check(skill, skill_dir, args.max_description)

    for problem in problems:
        print(problem)
    if problems:
        print(f"\n{len(problems)} problem(s)")
        return 1
    print("skills: frontmatter, budgets, links, script paths, MCP prefixes, vocabulary and script tests all clean")
    return 0


if __name__ == "__main__":
    sys.exit(main())
