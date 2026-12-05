#!/usr/bin/env bash
# Runs the benchmark gate (bench/gate/run.ts) on bench machine 1, quiet and at
# fixed clocks, in the base device class: 4 physical cores (2, 4, 6, 8) at
# 2.0 GHz (M13 decision 10). Started by hand, never by a hook (decision 2).
#
#   GATE_HEAD_SHA=<sha> GATE_BENCH_COMMIT=<sha> bench/gate/server-run.sh [run.ts args]
#
# The code arrives without .git (git archive + scp), so the two commits come
# from the caller; in a clone they default to git. Results: gate-results/ in
# this directory; the log: ~/bench/gate.log.
#
# `sudo -n bench-mode on` pauses the machine's other containers and fixes every
# core at 2.0 GHz; the trap switches it off whatever happens. ~/bench/.lock
# keeps two bench runs from overlapping. Dependencies install in one container
# with the network; the gate then runs in a second one with --network none and
# no token (decision 11).
set -u
# A closed SSH session sends SIGHUP: ignore it, and keep docker from passing
# signals into the container (--sig-proxy=false).
trap '' HUP
cd "$(dirname "$0")/../.."
if [ -d .git ]; then
  : "${GATE_HEAD_SHA:=$(git rev-parse HEAD)}"
  : "${GATE_BENCH_COMMIT:=$(git log -1 --format=%H -- bench)}"
fi
: "${GATE_HEAD_SHA:?set GATE_HEAD_SHA (no .git here)}"
: "${GATE_BENCH_COMMIT:?set GATE_BENCH_COMMIT (no .git here)}"
MACHINE=bench-machine-1
FLAGS=(--cpuset-cpus=2,4,6,8 --shm-size=2g --init --rm --sig-proxy=false)
LOG=~/bench/gate.log
mkdir -p ~/bench
exec > >(tee -a "$LOG") 2>&1
echo "== start $(date -Is) gate on $MACHINE, head $GATE_HEAD_SHA, bench $GATE_BENCH_COMMIT"
exec 9>~/bench/.lock
flock -n 9 || { echo "another bench run holds ~/bench/.lock"; exit 1; }

docker build -q -t isoloop-gate bench/gate || exit 1
mkdir -p .gate-home gate-results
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

# BENCH_MATRIX=1 adds the M5b throughput matrix (never gated); BENCH_VARIANT labels the reports.
EXTRA=()
[ -n "${BENCH_MATRIX:-}" ] && EXTRA+=(-e "BENCH_MATRIX=$BENCH_MATRIX")
[ -n "${BENCH_VARIANT:-}" ] && EXTRA+=(-e "BENCH_VARIANT=$BENCH_VARIANT")

docker run "${FLAGS[@]}" "${RUN_AS[@]}" --network none "${EXTRA[@]}" \
  -e GATE_HEAD_SHA="$GATE_HEAD_SHA" -e GATE_BENCH_COMMIT="$GATE_BENCH_COMMIT" \
  -e GATE_MACHINE="$MACHINE" -e GATE_DEVICE_CLASS=base \
  isoloop-gate node bench/gate/run.ts "$@"
STATUS=$?
echo "== gate exit $STATUS $(date -Is)"
exit "$STATUS"
