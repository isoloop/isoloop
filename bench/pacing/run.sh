#!/usr/bin/env bash
# M10 Bus pacing task 5 (docs/plans/m10-bus-pacing.md), inside the plant
# comparison's image. Started by server-run.sh, twice:
#
#   run.sh prepare   with the network: build isoloop, pack it, install and
#                    build plant and markets twice ("before" as pinned,
#                    "after" with @isoloop/* overridden to the packs)
#   run.sh measure   with --network none: ROUNDS interleaved rounds, each
#                    running both builds, in alternating order
#
# /work holds: iso/ (isoloop at the commit under test), web-before/ and
# web-after/ (the same isoloop/web commit), packs/, results/.
set -u
cd /work
ROUNDS=${ROUNDS:-5}
PNPM="pnpm --config.confirmModulesPurge=false"

prepare() {
  set -e
  (cd iso && $PNPM install --frozen-lockfile && pnpm build)
  rm -rf packs && mkdir packs
  for p in iso/packages/*; do (cd "$p" && pnpm pack --pack-destination /work/packs > /dev/null); done
  ls packs
  # "after": every @isoloop/* package and the CLI from the packs, also where
  # one package depends on another (overrides apply to the whole graph).
  {
    echo
    echo "# M10 task 5 'after' build: @isoloop/* from packed isoloop builds. Bench only."
    echo "overrides:"
    for f in packs/*.tgz; do
      b=$(basename "$f" .tgz)
      n=${b%-[0-9]*.[0-9]*.[0-9]*}
      if [ "$n" = isoloop ]; then name=isoloop; else name="@isoloop/${n#isoloop-}"; fi
      echo "  '$name': file:../packs/$b.tgz"
    done
  } >> web-after/pnpm-workspace.yaml
  (cd web-before && $PNPM install --frozen-lockfile)
  (cd web-after && $PNPM install --no-frozen-lockfile)
  for v in before after; do
    for app in plant markets; do
      (cd "web-$v" && pnpm --filter "./apps/dashboards/$app" build > "/work/results/build-$v-$app.log" 2>&1)
    done
    # Which libraries each build got, for the write-up.
    node -e "const p=require('/work/web-$v/apps/dashboards/plant/node_modules/@isoloop/bus/package.json');console.log('$v: @isoloop/bus', p.version)"
    grep -l deliveriesPerSec "/work/web-$v/apps/dashboards/plant/node_modules/@isoloop/bus/dist/"*.js > /dev/null \
      && echo "$v: bus has the delivery counter" || echo "$v: bus has no delivery counter"
  done
}

# Runs a step; a step that fails is run once more, then recorded (M13's crash rule).
step() {
  local label=$1
  shift
  "$@" && return 0
  echo "== $label failed (exit $?), once more"
  "$@" && return 0
  local code=$?
  echo "== $label failed again (exit $code), recorded"
  echo "$label exit $code" >> /work/results/failures.txt
}

serve() {
  local v=$1
  (cd "/work/web-$v/apps/dashboards/plant" && exec pnpm preview --port 4792 --strictPort > /dev/null 2>&1) &
  PLANT_PID=$!
  (cd "/work/web-$v/apps/dashboards/markets" && exec pnpm preview --port 4791 --strictPort > /dev/null 2>&1) &
  MARKETS_PID=$!
  until curl -sf http://localhost:4792 > /dev/null && curl -sf http://localhost:4791 > /dev/null; do sleep 1; done
}

unserve() {
  kill "$PLANT_PID" "$MARKETS_PID" 2> /dev/null
  wait "$PLANT_PID" "$MARKETS_PID" 2> /dev/null
  # vite preview runs under pnpm: make sure nothing keeps the ports.
  pkill -f "vite preview" 2> /dev/null
  sleep 2
}

measure() {
  for r in $(seq 1 "$ROUNDS"); do
    if [ $((r % 2)) -eq 1 ]; then order="before after"; else order="after before"; fi
    for v in $order; do
      out="/work/results/$v/r$r"
      mkdir -p "$out"
      echo "== round $r, $v, $(date -u +%FT%TZ)"
      serve "$v"
      local web="/work/web-$v/apps/dashboards"
      step "r$r $v plant compare" bash -c "cd $web/plant && pnpm compare:pairs --extra isoloop:matched \
        --rates 5 --rounds 1 --hold 0 --engines chromium,firefox,webkit --out $out/plant-compare"
      step "r$r $v markets compare" bash -c "cd $web/markets && pnpm compare:pairs --extra isoloop:matched \
        --sizes normal --rounds 1 --hold 0 --engines chromium,firefox --out $out/markets-compare"
      mkdir -p "$web/plant/.m10" && cp /work/iso/bench/pacing/probe.ts "$web/plant/.m10/"
      step "r$r $v probe" bash -c "cd $web/plant && OUT=$out/probe node .m10/probe.ts"
      unserve
    done
  done
  echo "== measured $(date -u +%FT%TZ)"
}

mkdir -p /work/results
case "${1:-}" in
  prepare) prepare ;;
  measure) measure ;;
  *) echo "usage: run.sh prepare|measure" >&2; exit 2 ;;
esac
