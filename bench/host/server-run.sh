#!/usr/bin/env bash
# Runs the host bench (bench/host/README.md) on bench machine 1, in the gate's
# image, on its 4 pinned cores and in bench mode, as bench/gate/server-run.sh
# does for the gate. Started by hand on the maintainer's word, never by a hook.
#
#   BENCH_COMMIT=<sha> BENCH_VARIANT=<name> bench/host/server-run.sh
#
# Run it from a copy of the commit under test (git archive + scp). To compare
# two commits, run it from a copy of each, one after the other. Results:
# bench-results/ in this directory; the log: ~/bench/host.log.
set -u
# A closed SSH session sends SIGHUP: ignore it, and keep docker from passing
# signals into the container (--sig-proxy=false).
trap '' HUP
cd "$(dirname "$0")/../.."
# The result files name the commit; a copy without .git can't.
[ -d .git ] && : "${BENCH_COMMIT:=$(git describe --always --dirty --abbrev=40 --exclude='*')}"
: "${BENCH_COMMIT:?set BENCH_COMMIT (no .git here)}"
FLAGS=(--cpuset-cpus=2,4,6,8 --shm-size=2g --init --rm --sig-proxy=false)
mkdir -p ~/bench
exec > >(tee -a ~/bench/host.log) 2>&1
echo "== start $(date -Is) host bench, variant ${BENCH_VARIANT:-main}, from $PWD"
exec 9>~/bench/.lock
flock -n 9 || { echo "another bench run holds ~/bench/.lock"; exit 1; }

docker build -q -t isoloop-gate bench/gate || exit 1
mkdir -p .gate-home bench-results
RUN_AS=(--user "$(id -u):$(id -g)" -e HOME=/work/.gate-home -v "$PWD":/work -w /work)

# Install with the network, before bench mode: it isn't measured.
docker run "${FLAGS[@]}" "${RUN_AS[@]}" isoloop-gate \
  bash -lc 'pnpm install --frozen-lockfile' || { echo "== install failed"; exit 1; }

# Bench mode fails if the containers are already paused: switch it on only
# when it's off, and off again in the trap either way.
cleanup() { sudo -n bench-mode off; echo "== bench-mode off $(date -Is)"; }
trap cleanup EXIT
if docker ps --filter status=paused -q | grep -q .; then
  echo "== containers already paused: bench mode is on"
else
  sudo -n bench-mode on || { echo "== bench-mode on failed"; exit 1; }
  echo "== bench-mode on $(date -Is)"
fi

docker run "${FLAGS[@]}" "${RUN_AS[@]}" --network none \
  -e BENCH_VARIANT="${BENCH_VARIANT:-main}" -e BENCH_ROUNDS="${BENCH_ROUNDS:-5}" \
  -e BENCH_ENGINES="${BENCH_ENGINES:-}" -e BENCH_COMMIT="$BENCH_COMMIT" \
  -e BENCH_CASE_MS="${BENCH_CASE_MS:-}" \
  isoloop-gate pnpm bench:host
STATUS=$?
echo "== host bench exit $STATUS $(date -Is)"
exit "$STATUS"
