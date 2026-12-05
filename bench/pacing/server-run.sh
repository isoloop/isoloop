#!/usr/bin/env bash
# M10 Bus pacing task 5 on bench machine 1: plant at 5 kHz and markets at size
# normal, `isoloop:matched`, built twice from one isoloop/web commit: as
# pinned ("before") and with @isoloop/* linked to this isoloop checkout
# ("after"). Started by hand on the maintainer's word, never by a hook.
#
#   WEB_SHA=<isoloop/web commit> bench/pacing/server-run.sh
#
# Run it from a copy of isoloop at the commit under test (git archive + scp,
# as for the gate). It works in ~/bench/m10/: iso/ is that copy, web-before/
# and web-after/ are clones of isoloop/web at WEB_SHA, results/ the output;
# the log is ~/bench/m10/run.log. The same 4 pinned cores and bench mode as
# the gate (bench/gate/server-run.sh): the build step has the network and runs
# before bench mode; the measuring step runs with --network none.
set -u
trap '' HUP
: "${WEB_SHA:?set WEB_SHA to the isoloop/web commit}"
ROUNDS=${ROUNDS:-5}
ISO=$(cd "$(dirname "$0")/../.." && pwd)
DIR=~/bench/m10
mkdir -p "$DIR"
exec > >(tee -a "$DIR/run.log") 2>&1
echo "== start $(date -Is) M10 pacing, web $WEB_SHA, isoloop from $ISO"
exec 9>~/bench/.lock
flock -n 9 || { echo "another bench run holds ~/bench/.lock"; exit 1; }

rm -rf "$DIR/iso" "$DIR/web-before" "$DIR/web-after" "$DIR/results"
cp -a "$ISO" "$DIR/iso"
git clone -q https://github.com/isoloop/web.git "$DIR/web-before" || exit 1
git -C "$DIR/web-before" checkout -q "$WEB_SHA" || exit 1
cp -a "$DIR/web-before" "$DIR/web-after"
mkdir -p "$DIR/results" "$DIR/.home"

docker build -q -t plant-compare "$DIR/web-before/apps/dashboards/plant/comparison" || exit 1
FLAGS=(--cpuset-cpus=2,4,6,8 --shm-size=2g --init --rm --sig-proxy=false)
RUN_AS=(--user "$(id -u):$(id -g)" -e HOME=/work/.home -v "$DIR":/work -w /work)

docker run "${FLAGS[@]}" "${RUN_AS[@]}" plant-compare bash /work/iso/bench/pacing/run.sh prepare \
  || { echo "== prepare failed"; exit 1; }

cleanup() { sudo -n bench-mode off; echo "== bench-mode off $(date -Is)"; }
trap cleanup EXIT
if docker ps --filter status=paused -q | grep -q .; then
  echo "== containers already paused: bench mode is on"
else
  sudo -n bench-mode on || { echo "== bench-mode on failed"; exit 1; }
  echo "== bench-mode on $(date -Is)"
fi

docker run "${FLAGS[@]}" "${RUN_AS[@]}" --network none -e ROUNDS="$ROUNDS" \
  plant-compare bash /work/iso/bench/pacing/run.sh measure
echo "== end $(date -Is) exit $?"
