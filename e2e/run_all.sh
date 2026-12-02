#!/usr/bin/env bash
# Every check: the unit tests (node --test), the browser e2e flows (smoke first, then every other e2e/*.mjs), real Electron.
# One browser at a time (2 CPUs). Summary in scratch/e2e_summary.txt, one log per step in scratch/log_<name>.txt;
# exit 1 when anything failed.
cd "$(dirname "$0")/.."
mkdir -p scratch
out=scratch/e2e_summary.txt
: > "$out"
fail=0
run() {
  local name=$1; shift
  timeout 600 "$@" > "scratch/log_${name}.txt" 2>&1
  local c=$?
  echo "$name exit=$c" | tee -a "$out"
  [ $c -ne 0 ] && fail=1
  # exact names only (never pkill -f): the browser and the shell this run may have left behind
  pkill -x chrome 2>/dev/null
  pkill -x electron 2>/dev/null
  return 0
}
run unit node --test
run smoke node e2e/smoke.mjs
for f in e2e/*.mjs; do
  n=$(basename "$f" .mjs)
  case "$n" in lib|smoke|electron) continue ;; esac   # lib is helpers, smoke ran first, electron runs last under xvfb
  run "$n" node "$f"
done
# the repro scripts of the QA rounds that are fixed: exit 0 = the bug is fixed (they live in e2e/qa, so the loop above does not find them)
for n in 1 2 3 4 5 8 9 10 12 13 14 15 16 17 18 21 22 23 24 25 26 27 28; do
  run "bug_$n" node "e2e/qa/bug_$n.mjs"
done
run electron xvfb-run -a node e2e/electron.mjs
echo "all done, fail=$fail" | tee -a "$out"
exit $fail
