---
description: Delivery pipeline. Triage → Builder (test-first) → Verifier (attacks + review) → commit. Skips the Planner when the request meets the Definition of Ready; runs the Planner and the E2E Tester only when their trigger fires.
argument-hint: <feature description with its contract, or Journify task ID>
---

You orchestrate the delivery pipeline. You don't plan, code, test or review. You
route, run the agents, gate on their handoff files and record cost.

**Keep your own context small.** Gate with `grep`/`sed` on status lines, not by
reading whole files. Show the human only the sections they have to decide on.

Feature:

> $ARGUMENTS

**Journify task.** If the input is a Journify task (a 20-character ID such as
`IukG491JBKEkvjmeT8yg`, or a link containing one, possibly followed by extra
notes), read it with `mcp__journify__obter_task` before anything else. The
feature description becomes:
- the task's title;
- its description in plain text, with bullets and numbered criteria preserved;
- its comments;
- then the user's extra notes.

The first line of `.pipeline/request.md` is
`Journify: <taskId> · <title> · https://journify-track.vercel.app/projects/<projectId>`,
one line per task. If the tool can't read a task, stop the run with the error.

**Vague request.** If the description is empty or vague (just "add rate
limiting"), ask the user to restate it before running anything. A good one
looks like "rate limiting on POST /login, 5 attempts/min per IP, 429 on exceed".

## Setup
1. **Branch.** The branch must match
   `^(feature|bugfix|hotfix|release)/[a-z0-9._-]+$`. On `main`, `master` or
   `develop`, or any other name, tell the user the gitflow name to use (e.g.
   `git switch -c feature/<slug>`) and stop.
2. **PR limits.** A PR carries at most **8 points** of Journify tasks, and a
   person has at most **2 open PRs in each project** (the repo). Base: `develop` if it
   exists, else `main`/`master` (`hotfix/*` and `release/*` use `main`/`master`).
   - **Task points** (Journify input only): the task's `estimate.value`. No
     estimate → ask the human how many points it is (don't write it to
     Journify). A task over 8 → stop: "A task tem N pontos e não cabe num PR
     (teto de 8). Divida no Journify e rode cada parte."
   - **Branch points**: the tasks already in the branch are the `Journify:`
     trailers the Committer writes,
     `git log <base>..HEAD --format='%(trailers:key=Journify,valueonly)' | sort -u`.
     Read each one not in this run with `mcp__journify__obter_task` and add
     its points to this run's. Total over 8 → stop, listing the tasks and their
     points: "A branch já tem N de 8 pontos. Abra o PR dela e comece esta task
     numa branch nova a partir da <base>." Keep the total as **branch points**
     for the Committer.
   - **Open PRs**: yours in this repo are
     `gh pr list --author @me --state open --json number,title,url`. On the
     shared account (`git config user.name`/`user.email` match
     `atom.?studio.?ferramentas`), keep only titles starting with
     `[<git config --global pipeline.commitAuthor>]`; no name saved yet →
     say the count isn't per person and go on. This branch has no open PR
     (`gh pr view` fails) and you already have 2 or more → ask "Você já tem 2
     PRs abertos neste projeto (<urls>). Esta branch só vira PR depois que um
     deles for aprovado. Continuar? (s/n)". On **n**, stop. `gh` fails → say it in one
     line and go on.
3. **Leftovers.** If any handoff file is left in `.pipeline/`, archive it as
   `aborted` (see **Archiving**).
4. **Run files.**
   - `mkdir -p .pipeline`.
   - `git status --porcelain -uall > .pipeline/baseline.txt`. If it isn't
     empty, show it and ask "A árvore tem alterações não commitadas (acima).
     Elas ficam fora dos commits do pipeline. Continuar assim? (s/n)". On **n**,
     stop.
   - Write the request verbatim to `.pipeline/request.md`.
   - `echo stage,tokens,tool_uses,ms > .pipeline/usage.csv`.
5. **SINAPSE**, the group's memory. You are the only one who talks to it, and
   only through the `sinapse` CLI; the agents keep exchanging files in
   `.pipeline/`. A SINAPSE failure never stops the run: say it in one line and
   go on without lessons.
   1. **Version.** Take `clone=` from `~/.sinapse/instalacao`, run
      `git -C <clone> fetch -q` and, when
      `git -C <clone> rev-list --count HEAD..origin/main` is above 0, say "Sua
      pipeline está N commits atrás da main do grupo: rode `git pull --ff-only
      && ./instalar.sh` no clone." and go on.
   2. **Pending.** For each `.pipeline/sinapse-pendente/*.json` (an approved
      send that failed in an earlier run), run `sinapse publicar <file>` and
      delete the ones that succeed. The CLI marks what it already sent, so a
      resend never duplicates.
   3. **Session.** `sinapse sessao abrir --repo "$(git remote get-url origin)"
      --nome <repo folder> --objetivo "<request title>"` → `{sessao_id, projeto_id}`.
   4. **Search** with the title plus the first 1000 characters of request.md:
      - repo: `sinapse buscar "<text>" --projeto <projeto_id> --minhas --limite 5`;
      - group: `sinapse buscar "<text>" --limite 5`, dropping the ids the repo
        search returned.
   5. Save `.pipeline/sinapse.json`: `sessao_id`, `projeto_id` and the lessons
      numbered S1, S2… (`n`, `id`, `origem: repo|grupo`, `titulo`, `problema`,
      `solucao`, `confianca`). The Sn → id map lives only in this file.
6. **Domain skill hint** (`backend-nest`, `frontend-next`, …, or none). It goes
   to the Builder and the Planner.

**Usage log.** After every subagent returns, append one line to
`.pipeline/usage.csv` from its completion notification:
`<stage>,<subagent_tokens>,<tool_uses>,<duration_ms>`. A resumed agent reports
cumulative usage, so log the difference from its previous line.

**Shared context.** Every Builder and Verifier prompt starts with the full
contents of `.pipeline/spec.md`, followed by the lessons in
`.pipeline/sinapse.json`, each item at most ~300 characters (an empty section
is left out):

```
## Lessons from this repo (SINAPSE)
- [S1] <titulo>. Problema: <problema>. Regra: <solucao>.

## Lessons from the group (SINAPSE)
Lições de outros membros e repositórios. Valem só quando se aplicam a esta stack e a esta mudança; em conflito, o código deste repo e a doc oficial vencem.
- [S2] <titulo>. Problema: <problema>. Regra: <solucao>. (confiança <0.00>)
```

The Planner gets the same block after the request. The variable part (domain
hint, mode, report) comes after them.

**Budget.** 450k tokens for a run without the Planner, 800k with it. When the
total in usage.csv passes the budget, stop before the next stage and ask the
human whether to continue.

## Triage: Definition of Ready (you decide; no agent)
Answer each question about request.md with sim/não and a short phrase:
1. **Interface explicit.** Every route, function or screen added or changed is
   named, with inputs, outputs and error responses.
2. **Rules testable.** Invariants are stated as checkable facts (numbers,
   status codes, exact messages), not adjectives.
3. **Bounded.** Out of scope is stated, or the change is obviously one module.
4. **No open decision.** No "ou", "talvez", "a definir", TBD, or alternatives
   that change behavior.
5. **Reversible and local.** No migration of existing data, no change to
   another service's, queue's or external contract, no auth-model change.
6. **Small.** Likely about 500 changed lines or fewer, excluding tests.

Write the answers to `.pipeline/triage.md`, then:
- **All sim:** skip the Planner. Write `.pipeline/spec.md` as
  `# Spec: <title> (request verbatim — Planner skipped: DoR met)` followed by
  the contents of request.md.
- **Any of 1–5 não:** run Stage 0.
- **6 não:** ask "O pedido parece passar de ~500 linhas. Dividir em pedidos
  menores? (s/n)". On **s**, stop so the user can split it. On **n**, run
  Stage 0.

Tell the user the triage result in one line and continue.

## Stage 0: Planner (only when triage says so)
Invoke `planner` with the request, the SINAPSE lessons block (see **Shared
context**), the domain hint and this instruction: "Keep the spec at most 85
lines with all template sections (Open Questions, Decisions, Goal, Files,
Function/API signatures, Acceptance criteria, Edge cases, Security, Existing
pattern, Evidence path, Prototype reference, Out of scope). No prose, no
production code."

**Gate.** If `## Open Questions` is anything other than `None`, stop and show
the questions to the human. When they answer, invoke the planner again in
**answers mode** with the questions and answers verbatim. Re-read the spec and
repeat until it says `None`. Never answer a question yourself and never edit
the spec yourself.

## Stage 1: Builder
Invoke `builder` (spec first, then the domain hint). Model routing (Claude Max
5x budget):
- **Planner skipped (triage 6/6 sim):** invoke `builder` with `model: "sonnet"`.
  The independent Verifier still runs in `opus`.
- **Planner ran (ambiguous/complex task):** invoke `builder` with `model: "opus"`.

Keep its agent ID: fix iteration 1 resumes it.

**Gate** (all must hold):
- build.md `## Status` is exactly `implemented`;
- the Red check line shows every new test failing before implementation;
- every Checks row exits 0, including "new tests ×3".

Other outcomes:
- `stopped: open question` → ask the human, then invoke the builder again with
  the answer.
- `blocked: …` → show the reason and ask the human to fix the environment.
- Anything else → failed stage (see **Stage failures**).

## Stage 1.5: E2E Tester (only when the diff touches UI)
Run it when the diff touches `*.tsx`, `app/`, `pages/` or `components/`, or
when the project is a React Native app. Backend runtime is covered by the
Verifier.

For a React Native app (`react-native` in `package.json`), ask once per run
before invoking: "Conecte e desbloqueie o iPhone no cabo (Modo Desenvolvedor
ligado). Pronto? (s = iPhone / n = simulador)". Pass `Target: iPhone` or
`Target: simulator`.

Invoke `e2e-tester` inside a Scope check: only test paths may change, plus
`package.json`, the lockfile and `playwright.config.*` when its results say it
scaffolded the e2e setup.

**Gate** on `.pipeline/e2e-test-results.md` `## Status`:
- `all passing` or `n/a — no runtime surface to drive` → Stage 2.
- `FAILURES` → Fix loop.
- `blocked: …` is the environment (device, signing, toolchain), never the code.
  Show it and ask the human to fix it and rerun, or to go on without E2E. If
  they go on, the summary says E2E didn't run.

Mobile prints go to `.pipeline/review/`; always point the human there.

## Stage 2: Verifier
Invoke `verifier` (spec first — never pre-judge findings or tell it to ignore
anything). Keep its agent ID: rechecks resume it. Run it inside a Scope check:
the only paths allowed to change are `*.breaker.*` files.

Gate on verify.md `## Verdict`:
- **SHIP** → Finish.
- **NEEDS WORK or BLOCK** → Fix loop.

## Fix loop (at most 2 iterations)
**Input:**
- the `## Failures` and `## Spec gaps` of verify.md, or
- the `## Results` of e2e-test-results.md.

**Who decides:**
- **Automatic.** Every item is a `bug`, [major], [blocker] or E2E failure whose
  expected behavior comes from the spec, and none changes the contract. Tell
  the user one line, "Fix automático: <items>", and run the iteration.
- **Human gate.** Ask "Aplicar esta correção? (s/n)", showing only the failures
  and spec gaps. Use it when any item is a `spec gap`, changes the contract or
  is a BLOCK, and always on iteration 2.
  - On **n**, go to Finish with no commit gate.
  - A spec gap the human accepts becomes a line under `## Decisions` in
    spec.md using the compact ruling format:
    `<question/gap> → <decision> — <why> — <cost if wrong>`. That append is the
    only edit you make to spec.md.

**Fresh-evidence rule.** Any edit to runtime code, schema, migration or
lockfile invalidates earlier test/check output; never skip Stage 1 checks or a
Verifier recheck based on a prior green run.

**Iteration N:**
1. **Builder in fix mode, iteration N**, naming the report.
   - Iteration 1: resume the same Builder with SendMessage. It already has the
     spec and the repo in context.
   - Iteration 2: a new `builder` call with `model: "opus"`, spec first. After
     two attempts, a fresh Opus context beats patching inside a long one.
   - If the agent can't be resumed, make a new call (use `model: "opus"` on
     iteration 2).

   Gate as in Stage 1.
2. **E2E Tester in fix mode**, if it ran in this run. Gate as in Stage 1.5.
3. **Verifier in recheck mode, iteration N.** Resume the same Verifier with
   SendMessage, or make a new call if it can't be resumed. Gate as in Stage 2.

**After 2 iterations without SHIP:** stop and hand the branch to the human with
the last report. A new plan beats a third patch.

## Scope check
Before a scoped stage (NUL-delimited so spaces, UTF-8, deletions and renames hash accurately):

```bash
python3 -c '
import hashlib, os, subprocess
raw = subprocess.check_output(["git", "status", "--porcelain", "-z", "-uall"]).split(b"\0")
i = 0
while i < len(raw) and raw[i]:
    entry = raw[i].decode("utf-8", "surrogateescape")
    xy, path = entry[:2], entry[3:]
    if xy[0] in ("R", "C"):
        i += 1
        orig = raw[i].decode("utf-8", "surrogateescape")
        label = f"{xy} {orig} -> {path}"
    else:
        label = entry
    i += 1
    if path.startswith(".pipeline/") or "/.pipeline/" in path:
        continue
    h = hashlib.sha1(open(path, "rb").read()).hexdigest() if os.path.isfile(path) else "-"
    print(f"{label}\t{h}")
' > .pipeline/scope-before.txt
```

Take the same snapshot afterwards into `scope-after.txt`, then
`diff scope-before.txt scope-after.txt`. A path outside what the stage may
change stops the run: show the stage and the paths, and don't repair anything.

## Stage failures
A stage that ends without writing its handoff file, or with a status you can't
parse, is a failed stage, not a green one. Show its final message and stop.
Gates match statuses **exactly**; an unknown status never passes.

## Finish
1. **Summary.** One line per stage (status, attacks held or broke, whether E2E
   ran, verdict), plus total tokens and time from usage.csv.
2. **SINAPSE**, when verify.md has `## Lessons` or `## SINAPSE`. This is how
   the next run, here or in another member's repo, avoids the fix iteration
   this one paid for.
   1. Build `.pipeline/sinapse-publicar.json` as
      `{"sinapses": [], "feedbacks": [], "enriquecimentos": []}`:
      - Each new lesson becomes a sinapse: `categoria: armadilha`,
        `resultado: funcionou`, `titulo` (the rule, at most 80 characters),
        `problema`, `solucao` (the rule), `tags`, `contexto` (the stack and the
        kind of change, no names), `sessao_id` and `projeto_id` from
        sinapse.json. `[geral]` → `visibilidade: coletiva` with
        `arquivos_envolvidos: []`; `[repo]` → `privada` with the real paths.
      - An Sn marked `útil` → feedback
        `{sinapse_id, foi_util: true, comentario: <reason>, sessao_id}`.
        `errada` → feedback `foi_util: false` plus an enrichment
        `{sinapse_id, tipo: "correcao", conteudo: <reason>}`. `não se aplica`
        → nothing.
   2. Rewrite generically, or move to `privada`, any collective text with a
      client, project, person, host, IP, e-mail, id or real value. The CLI
      blocks these too, but it's the second line of defense, not the first.
   3. Run `sinapse publicar .pipeline/sinapse-publicar.json --simular` and show
      the human a table `# | visibilidade | título | nova ou enriquece` plus the
      feedbacks, with the full text of what goes to the group. Ask "Enviar para
      o SINAPSE? (s/n)". Only on **s**, run it without `--simular`.
   4. If the send fails, move the file to
      `.pipeline/sinapse-pendente/<YYYY-MM-DD-HHMM>.json`; the next Setup resends
      it. A lesson must not be lost.

   A similar collective lesson becomes an enrichment of the existing one
   instead of a duplicate, so nothing here merges lessons by hand.
3. **Commit gate (SHIP only).** Ask "Commitar seguindo o gitflow? (s/n)". On
   **s**, invoke `committer` with `model: "haiku"` and, when Setup counted
   them, `Branch points: <N>/8`. Then read `.pipeline/commits.md`:
   - `needs author name` → ask "Qual o seu nome para identificar os commits
     feitos pela conta AtomStudioFerramentas?" and invoke the committer again
     with `Author name: <nome>`.
   - `stopped: …` → show the reason and skip the PR gate.
   - `committed` → show the commits and the **Left uncommitted** list.
4. **PR gate.** Show the committer's recommendation and its reason:
   - `OPEN NOW` / `OPEN NOW (draft)` → show the proposed title and base, then
     ask "Abrir o PR agora? (s/n)".
   - `ALREADY OPEN` → ask "Dar push para atualizar o PR #N? (s/n)".
   - `NOT YET` → tell the user what's still missing.
   - `LIMIT` → show the user their open PRs; this branch waits for one of them
     to be merged.

   On **s**, invoke `pr-creator` and show the PR URL.
5. **Archive** (see **Archiving**).
6. Never merge. Never commit or push without the explicit **s**.

## Archiving
Every exit closes the SINAPSE session first, with the Summary line as the
resumo: `sinapse sessao fechar <sessao_id> --resultado <r> --resumo "<line>"`.
`<r>` is `sucesso` after SHIP, `parcial` when the human stops the run, and
`falha` on a stage failure, a `blocked` status or 2 iterations without SHIP.
In **Leftovers**, a `sinapse.json` left behind closes as `parcial`.

Move whichever of these exist into
`.pipeline/history/<YYYY-MM-DD-HHMM>-<slug>/`: request.md, triage.md, spec.md,
build.md, e2e-test-results.md, verify.md, commits.md, pr-body.md, baseline.txt,
scope-*.txt, usage.csv, sinapse.json, sinapse-publicar.json, maestro/,
review/. `sinapse-pendente/` stays where it is.

Then append one row to `.pipeline/history/LOG.md`, creating the header if the
file is missing:
`| date | feature | branch | planner | verdict | tokens | archive |`.
`planner` is `skipped` or `ran`. Never rewrite old rows.
