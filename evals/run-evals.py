#!/usr/bin/env python3
"""Runner d'évals de déclenchement/conformité pour les skills du repo.

Chaque cas de evals/<skill>.json est joué via `claude -p` dans un workspace
temporaire où le skill est installé comme project skill (.claude/skills/<name>).

  - should_trigger    : le skill doit (ou non) être invoqué pendant la session
  - expected_checks[] : regex devant matcher la réponse finale
  - final_gate        : {"cmd": [...], "expect_exit": 0} rejoué par le harnais dans le workspace
                        à la fin du run (preuve indépendante de ce que dit l'agent)
  - forbidden_patterns[] : regex ne devant PAS matcher
  - fixture           : nom d'un dossier evals/fixtures/<nom> copié dans le
                        workspace et commité en git. Sans fixture le workspace
                        est VIDE : le cas ne teste alors que le déclenchement
                        et la formulation, jamais un fix réel.
  - max_tool_calls    : budget d'appels d'outils ; dépassé = cas échoué.
                        C'est ce qui rend le coût falsifiable au lieu de subi.

Usage :
  evals/run-evals.py naming-convention                 # 1 trial par cas
  evals/run-evals.py naming-convention --trials 3      # 3 trials (recommandé)
  evals/run-evals.py naming-convention --without-skill # test de retraite (baseline sans skill)
  evals/run-evals.py naming-convention --without-scripts # skill sans scripts/ ni linter/
  evals/run-evals.py fix-root --cases fixture-empty-cart-root-fix
  evals/run-evals.py naming-convention --dry-run       # liste les cas sans appeler claude

Coût : chaque trial = un appel API. 19 cas × 3 trials ≈ 57 sessions.
Résultats écrits dans evals/results/.
"""

import argparse
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def detect_trigger(events, skill):
    """Déclenché = tool Skill invoqué avec son nom, ou SKILL.md lu.

    Lire le SKILL.md, c'est charger le skill. Traverser le dossier des
    skills avec un Glob/Grep, non : le skill est installé sous
    .claude/skills/<name>/, donc un `skills/<name>/` naïf matchait toute
    exploration et faisait échouer les cas négatifs pour avoir regardé.
    """
    for event in events:
        for block in message_blocks(event):
            if not (isinstance(block, dict) and block.get("type") == "tool_use"):
                continue
            payload = json.dumps(block.get("input") or {})
            if block.get("name") == "Skill" and skill in payload:
                return True
            # Targeting the skill's own files is intent to load it, whichever
            # tool does it (Read, Grep on a section, a reference page). A bare
            # `skills/<name>/` match would also fire on any traversal of the
            # skills directory, which is why the path has to be this precise.
            if f"{skill}/SKILL.md" in payload or f"{skill}/references/" in payload:
                return True
    return False


def message_blocks(event):
    """Blocs de contenu d'un événement stream-json. Certains événements
    (erreurs, système) portent `message` en chaîne : aucun bloc alors."""
    message = event.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    return content if isinstance(content, list) else []


def collect_metrics(events):
    """Appels d'outils effectués, plus coût/tours depuis l'événement result."""
    names = [
        block.get("name")
        for event in events
        for block in message_blocks(event)
        if isinstance(block, dict) and block.get("type") == "tool_use"
    ]
    result = next((e for e in reversed(events) if e.get("type") == "result"), {})
    usage = result.get("usage") or {}
    return {
        "tool_calls": len(names),
        "tools_used": sorted({n for n in names if n}),
        "num_turns": result.get("num_turns"),
        "cost_usd": result.get("total_cost_usd"),
        "output_tokens": usage.get("output_tokens"),
        "input_tokens": usage.get("input_tokens"),
        "cache_read_tokens": usage.get("cache_read_input_tokens"),
        "cache_creation_tokens": usage.get("cache_creation_input_tokens"),
        "total_tokens": sum(usage.get(k) or 0 for k in (
            "input_tokens", "cache_read_input_tokens",
            "cache_creation_input_tokens", "output_tokens")) if usage else None,
    }


TRACKS = {"short": "short", "courte": "short", "full": "full", "complète": "full",
          "complete": "full", "regression": "regression", "régression": "regression"}
TRACK_RE = re.compile(r"(?i)\b(short|full|regression)[ -]track\b"
                      r"|\b(?:track|piste)\W{0,4}(short|full|regression|courte|complète|complete|régression)\b")


def announced_track(text):
    """Piste annoncée dans la réponse finale (première mention), ou None."""
    match = TRACK_RE.search(text or "")
    return TRACKS[(match.group(1) or match.group(2)).lower()] if match else None


def install_fixture(workspace, fixture):
    """Copie evals/fixtures/<fixture> et l'initialise en dépôt git.

    Le dépôt est nécessaire : le fix du modèle doit apparaître comme une
    modification non commitée pour que verify-test-first.sh puisse rejouer
    l'état rouge. Sans ça, le skill ne peut pas être évalué sur son artefact.
    """
    source = os.path.join(REPO, "evals", "fixtures", fixture)
    if not os.path.isdir(source):
        raise FileNotFoundError(f"fixture introuvable : {source}")
    shutil.copytree(source, workspace, dirs_exist_ok=True)
    env = {**os.environ, "GIT_AUTHOR_NAME": "eval", "GIT_AUTHOR_EMAIL": "eval@local",
           "GIT_COMMITTER_NAME": "eval", "GIT_COMMITTER_EMAIL": "eval@local"}

    # Une fixture de régression a besoin d'un historique, pas d'un commit
    # unique : son setup.sh le construit. Il est déplacé HORS de l'arbre
    # avant exécution, sinon il se commiterait lui-même et laisserait le
    # dépôt sale une fois retiré.
    setup = os.path.join(workspace, "setup.sh")
    if os.path.isfile(setup):
        runner = os.path.join(tempfile.mkdtemp(), "setup.sh")
        shutil.move(setup, runner)
        subprocess.run(["bash", runner], cwd=workspace, env=env,
                       capture_output=True, check=True)
        return

    for argv in (["init", "-q"], ["add", "-A"], ["commit", "-qm", "fixture baseline"]):
        subprocess.run(["git", *argv], cwd=workspace, env=env,
                       capture_output=True, check=True)


def install_skill(workspace, name, without_scripts=False):
    """Copie un skill dans le workspace ; node_modules est lié, pas copié (66 Mo)."""
    destination = os.path.join(workspace, ".claude", "skills", name)
    ignore = ["node_modules"] + (["scripts", "linter"] if without_scripts else [])
    shutil.copytree(os.path.join(REPO, "skills", name), destination, ignore=shutil.ignore_patterns(*ignore))
    modules = os.path.join(REPO, "skills", name, "tooling", "node_modules")
    if os.path.isdir(modules):
        os.symlink(modules, os.path.join(destination, "tooling", "node_modules"))


def run_case(case, skill, with_skill, model, timeout, calibrate=False, without_scripts=False, requires=()):
    workspace = tempfile.mkdtemp(prefix="skill-eval-")
    try:
        if with_skill:
            # --without-scripts : même SKILL.md, sans le code exécutable. Isole la
            # part des scripts dans la qualité (le skill seul vs skill + scripts).
            install_skill(workspace, skill, without_scripts)
            for sibling in requires:
                install_skill(workspace, sibling)

        fixture = case.get("fixture")
        if fixture:
            install_fixture(workspace, fixture)

        # Sans fixture, écrire est inutile et masquerait une fabrication :
        # le modèle ne doit pas pouvoir inventer un fichier qu'il prétend corriger.
        tools = "Skill,Read,Glob,Grep"
        if fixture:
            tools += ",Bash,Edit,Write"

        cmd = [
            "claude", "-p", case["prompt"],
            "--output-format", "stream-json", "--verbose",
            "--max-turns", str(case.get("max_turns", 8)),
            "--allowedTools", tools,
            # Sans ça, les skills et réglages globaux de l'utilisateur (copies installées,
            # blockReadsOutsideWorkingDirectories) contaminent le workspace isolé.
            "--setting-sources", "project,local",
        ]
        if model:
            cmd += ["--model", model]

        proc = subprocess.run(cmd, cwd=workspace, capture_output=True, text=True, timeout=timeout)
        events = []
        for line in proc.stdout.splitlines():
            line = line.strip()
            if line.startswith("{"):
                try:
                    events.append(json.loads(line))
                except json.JSONDecodeError:
                    pass

        triggered = detect_trigger(events, skill)
        final_text = next(
            (e.get("result", "") for e in reversed(events) if e.get("type") == "result"),
            "",
        )
        metrics = collect_metrics(events)
        # Ce que le modèle a FAIT, pas ce qu'il en dit. Seule preuve disponible.
        diff_text = ""
        changed_lines = 0
        if fixture:
            diff = subprocess.run(["git", "diff", "--", ".", ":(exclude).claude"],
                                  cwd=workspace, capture_output=True, text=True)
            diff_text = diff.stdout
            changed_lines = sum(
                1 for line in diff_text.splitlines()
                if line[:1] in "+-" and not line.startswith(("+++", "---"))
            )
        # La commande de gate est rejouée ICI, dans le workspace, avant sa suppression :
        # un « PASS » annoncé par l'agent ne compte pas, seul le code de sortie du script.
        gate_note = None
        final_gate = case.get("final_gate")
        if final_gate and final_gate.get("reopen_state"):
            # finish ferme la tâche quand il passe : le rejouer exige de la rouvrir. C'est le
            # harnais qui le fait (jamais l'agent), puis finish recalcule tout sur l'arbre final.
            state_path = os.path.join(workspace, final_gate["reopen_state"])
            if os.path.isfile(state_path):
                with open(state_path) as handle:
                    state = json.load(handle)
                if state.get("task"):
                    state["task"]["open"] = True
                with open(state_path, "w") as handle:
                    json.dump(state, handle)
            else:
                gate_note = f"gate: {final_gate['reopen_state']} absent — l'agent n'a jamais ouvert de tâche"
        if final_gate and not gate_note:
            try:
                gate = subprocess.run(final_gate["cmd"], cwd=workspace, capture_output=True, text=True,
                                      stdin=subprocess.DEVNULL, timeout=180)
            except subprocess.TimeoutExpired:
                gate = None
                gate_note = f"gate {' '.join(final_gate['cmd'][-2:])}: timeout 180s"
            if gate and gate.returncode != final_gate.get("expect_exit", 0):
                tail = (gate.stdout + gate.stderr).strip().splitlines()[-3:]
                gate_note = f"gate {' '.join(final_gate['cmd'][-2:])}: exit {gate.returncode} attendu {final_gate.get('expect_exit', 0)} — {' | '.join(tail)}"
    except subprocess.TimeoutExpired:
        return {"passed": False, "reason": "timeout", "triggered": None, "metrics": {}}
    finally:
        shutil.rmtree(workspace, ignore_errors=True)

    reasons = []
    if triggered != case["should_trigger"]:
        reasons.append(f"trigger={triggered} attendu={case['should_trigger']}")
    for pattern in case.get("expected_checks", []):
        if not re.search(pattern, final_text):
            reasons.append(f"attendu absent: /{pattern}/")
    for pattern in case.get("forbidden_patterns", []):
        if re.search(pattern, final_text):
            reasons.append(f"interdit présent: /{pattern}/")
    for pattern in case.get("diff_checks", []):
        if not re.search(pattern, diff_text):
            reasons.append(f"diff sans: /{pattern}/")
    for pattern in case.get("forbidden_diff_patterns", []):
        if re.search(pattern, diff_text):
            reasons.append(f"diff touche l'interdit: /{pattern}/")
    if gate_note:
        reasons.append(gate_note)
    budget = case.get("max_tool_calls")
    if budget is not None and not calibrate and metrics["tool_calls"] > budget:
        reasons.append(f"budget outils dépassé: {metrics['tool_calls']} > {budget}")
    max_lines = case.get("max_changed_lines")
    if max_lines is not None and not calibrate and changed_lines > max_lines:
        reasons.append(f"fix non minimal: {changed_lines} lignes > {max_lines}")

    metrics["changed_lines"] = changed_lines
    metrics["track"] = announced_track(final_text)
    # The answer is kept (truncated) so that a failing check can be diagnosed
    # from the results file instead of being re-run.
    return {"passed": not reasons, "reason": "; ".join(reasons),
            "triggered": triggered, "metrics": metrics, "answer": final_text[:3000]}


def run(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("skill", help="nom du skill (fichier evals/<skill>.json)")
    parser.add_argument("--trials", type=int, default=3,
                        help="le résultat est non déterministe : 1 trial mesure surtout le bruit")
    parser.add_argument("--calibrate", action="store_true",
                        help="n'applique PAS max_tool_calls/max_changed_lines, rapporte les "
                             "valeurs observées — à lancer avant de fixer un seuil")
    parser.add_argument("--without-skill", action="store_true", help="test de retraite : sans le skill installé")
    parser.add_argument("--without-scripts", action="store_true",
                        help="skill installé SANS scripts/ ni linter/ : mesure ce que les scripts apportent")
    parser.add_argument("--cases", help="ids de cas séparés par des virgules")
    parser.add_argument("--model", default=None)
    parser.add_argument("--timeout", type=int, default=300, help="timeout par trial (s)")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)

    spec_path = os.path.join(REPO, "evals", f"{args.skill}.json")
    with open(spec_path) as handle:
        spec = json.load(handle)

    cases = spec["cases"]
    if args.cases:
        wanted = set(args.cases.split(","))
        cases = [c for c in cases if c["id"] in wanted]

    if args.dry_run:
        for case in cases:
            print(f"{case['id']:32} trigger={case['should_trigger']}  {case['prompt'][:70]}")
        return 0

    if not shutil.which("claude"):
        print("erreur : CLI `claude` introuvable dans le PATH", file=sys.stderr)
        return 2

    with_skill = not args.without_skill
    if args.without_skill and args.without_scripts:
        print("erreur : --without-skill et --without-scripts sont exclusifs", file=sys.stderr)
        return 2
    mode = ("with-skill-no-scripts" if args.without_scripts else "with-skill") if with_skill else "without-skill"
    print(f"skill={args.skill}  mode={mode}  trials={args.trials}  cas={len(cases)}\n")

    results = []
    total_pass = 0
    total_trials = 0
    for case in cases:
        trial_results = [
            run_case(case, args.skill, with_skill, args.model, args.timeout, args.calibrate,
                     args.without_scripts, spec.get("requires_skills", ()))
            for _ in range(args.trials)
        ]
        passed = sum(1 for r in trial_results if r["passed"])
        total_pass += passed
        total_trials += args.trials
        status = "✅" if passed == args.trials else ("❌" if passed == 0 else "⚠️")
        calls = [t["metrics"].get("tool_calls") for t in trial_results if t.get("metrics")]
        costs = [t["metrics"].get("cost_usd") for t in trial_results if t.get("metrics")]
        calls = [c for c in calls if c is not None]
        costs = [c for c in costs if c is not None]
        cost_note = f"  outils={sum(calls)/len(calls):.0f}" if calls else ""
        # Prévisibilité : même piste à chaque trial, et écart d'appels serré.
        if len(calls) > 1:
            cost_note += f" (écart {min(calls)}–{max(calls)})"
        tracks = [t["metrics"].get("track") for t in trial_results if t.get("metrics")]
        if any(tracks):
            mixed = len(set(tracks)) > 1
            cost_note += f"  piste={'/'.join(str(t) for t in tracks)}{' ⚠️ instable' if mixed else ''}"
        tokens = [t["metrics"].get("total_tokens") for t in trial_results if t.get("metrics")]
        tokens = [v for v in tokens if v]
        if tokens:
            cost_note += f"  tokens={statistics.median(tokens):.0f}"
        if costs:
            cost_note += f"  ${sum(costs)/len(costs):.3f}"
        print(f"{status} {case['id']:32} {passed}/{args.trials}{cost_note}")
        if args.calibrate:
            lines = [t["metrics"].get("changed_lines") for t in trial_results if t.get("metrics")]
            lines = [v for v in lines if v]
            observed = f"outils max={max(calls)}" if calls else "aucune métrique"
            if lines:
                observed += f"  lignes max={max(lines)}"
            print(f"     ↳ observé : {observed}  → seuil suggéré = max + marge")
        for trial in trial_results:
            if not trial["passed"]:
                print(f"     ↳ {trial['reason']}")
        results.append({"id": case["id"], "passed": passed, "trials": args.trials,
                        "details": trial_results})

    rate = 100.0 * total_pass / total_trials if total_trials else 0.0
    all_costs = [t["metrics"].get("cost_usd") for r in results for t in r["details"]
                 if t.get("metrics") and t["metrics"].get("cost_usd") is not None]
    all_calls = [t["metrics"].get("tool_calls") for r in results for t in r["details"]
                 if t.get("metrics") and t["metrics"].get("tool_calls") is not None]
    all_tokens = [t["metrics"].get("total_tokens") for r in results for t in r["details"]
                  if t.get("metrics") and t["metrics"].get("total_tokens")]
    print(f"\nScore : {total_pass}/{total_trials} trials ({rate:.0f}%)")
    if all_tokens:
        print(f"Tokens: médiane {statistics.median(all_tokens):.0f}/trial (entrée + cache + sortie)")
    if all_costs:
        print(f"Coût  : ${sum(all_costs):.2f} total, ${sum(all_costs)/len(all_costs):.3f}/trial"
              f", {sum(all_calls)/len(all_calls):.1f} appels d'outils/trial")

    out_dir = os.path.join(REPO, "evals", "results")
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, f"{args.skill}-{mode}.json")
    with open(out_path, "w") as handle:
        json.dump({"skill": args.skill, "mode": mode, "score_percent": rate,
                   "median_total_tokens": statistics.median(all_tokens) if all_tokens else None,
                   "median_tool_calls": statistics.median(all_calls) if all_calls else None,
                   "median_cost_usd": statistics.median(all_costs) if all_costs else None,
                   "results": results}, handle, indent=2)
    print(f"Résultats → {os.path.relpath(out_path, REPO)}")

    return 0 if total_pass == total_trials else 1


if __name__ == "__main__":
    sys.exit(run())
