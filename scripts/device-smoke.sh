#!/usr/bin/env bash
# A check with your real sound device, from a checkout: the engine starts as it does for the window,
# finds the input you chose there (or the desktop's), records from IN 1 into a throwaway song (one
# take at once, one after a count-in) and never connects its outputs, so nothing is heard.
# Run it only while no other program plays or records. Evidence stays in ~/.cache/kb-smoke.*.
# KB_ENGINE_BIN names another engine than build/engine-dist. Needs: node, jq, ffprobe, pw-link.
set -euo pipefail

ROOT=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
W=$(mktemp -d "$HOME/.cache/kb-smoke.XXXXXX")
# The input krasibeats-engine-start picks, by its PipeWire node names: pw-link shows those.
node --input-type=module - "$ROOT" > "$W/input-nodes" <<'JS'
const { default: path } = await import('node:path');
const load = (file) => import(path.join(process.argv[2], 'core/src', file));
const { audioSettings, automaticInput, findDevice, pwDump, readAudioGraph } = await load('audio/devices.ts');
const { corePaths } = await load('locations.ts');
const { readSettings } = await load('store/settings.ts');
const { input } = audioSettings((await readSettings(corePaths().configDir)).audio);
const graph = readAudioGraph(await pwDump());
const device = input ? findDevice(graph.inputs, input) : automaticInput(graph);
process.stdout.write((device?.nodes ?? []).map((node) => `${node}\n`).join(''));
JS
# No input, nothing to prove: say so instead of failing on a missing device.
if [ ! -s "$W/input-nodes" ]; then
  echo "SKIP: the input you chose is not connected, or this computer has none"
  rm -r "$W"
  exit 2
fi
SOCK=$W/run/krasibeats/engine.sock
mkdir -p "$W/run/krasibeats" "$W/config" "$W/songs" "$W/engine"
ENGINE_PID='' CORE_PID=''

cleanup() {
  [ -n "$CORE_PID" ] && kill "$CORE_PID" 2>/dev/null || true
  [ -n "$ENGINE_PID" ] && kill "$ENGINE_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT
fail() { echo "FAIL: $*"; echo "logs: $W"; exit 1; }
ok() { echo "ok: $*"; }

# The engine keeps the real runtime dir: pw-jack finds PipeWire through it.
"$ROOT/bin/krasibeats-engine-start" --socket "$SOCK" --no-output-connect --config-dir "$W/engine" \
  > "$W/engine.log" 2>&1 &
ENGINE_PID=$!
for _ in $(seq 200); do [ -S "$SOCK" ] && break; sleep 0.1; done
[ -S "$SOCK" ] || fail "the engine did not open its socket"
ok "engine runs on JACK (pid $ENGINE_PID)"

# The core and kb get throwaway config, runtime and songs dirs: the real ones stay untouched.
# pw-link still needs the real runtime dir to reach PipeWire.
REAL_RUNTIME=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
pwlink() { XDG_RUNTIME_DIR=$REAL_RUNTIME pw-link "$@"; }
export XDG_RUNTIME_DIR=$W/run XDG_CONFIG_HOME=$W/config KB_SONGS_DIR=$W/songs
node "$ROOT/core/src/main.ts" --engine socket --port 0 > "$W/core.log" 2>&1 &
CORE_PID=$!
kb() { node "$ROOT/bin/kb.ts" "$@"; }
for _ in $(seq 100); do kb status --json > "$W/status.json" 2>/dev/null && break; sleep 0.2; done
jq -e . "$W/status.json" > /dev/null || fail "the core did not answer"
# The engine reports the interface a moment after it starts.
for _ in $(seq 50); do
  kb status --json > "$W/status.json" && jq -e '.engine.deviceOk' "$W/status.json" > /dev/null && break
  sleep 0.2
done
echo "status: $(jq -c . "$W/status.json")"
jq -e '.engine.deviceOk and .engine.driver == "jack"' "$W/status.json" > /dev/null \
  || fail "the engine does not see the audio interface"
ok "the engine sees the audio interface"

kb call song.new '{"name":"device smoke"}' > /dev/null
kb call click.set '{"on":false}' > /dev/null
kb call countIn.set '{"bars":0}' > /dev/null
TRACK=$(kb call track.add '{"kind":"audio","name":"IN 1 smoke","input":"in1"}' | jq -r .trackId)
kb call track.arm "{\"trackId\":\"$TRACK\",\"on\":true}" > /dev/null
kb call transport.record '{}' > /dev/null
sleep 2
kb call transport.stop '{}' > /dev/null
sleep 0.5

# Links per port ("port<TAB>-><TAB>peer"): a plain grep -A would read the next port's links too.
pwlink -o > "$W/ports.txt"
pwlink -l | awk '
  /^[^ ]/ { port = $0; next }
  /\|->/ { sub(/^ *\|-> */, ""); print port "\t->\t" $0 }
  /\|<-/ { sub(/^ *\|<- */, ""); print port "\t<-\t" $0 }' > "$W/links.tsv"
CLIENT=$(grep -E ':out_L$' "$W/ports.txt" | grep -i -m1 krasibeats | cut -d: -f1 || true)
[ -n "$CLIENT" ] || fail "no krasibeats out_L port in the graph"
OUT_LINKS=$(awk -F'\t' -v c="$CLIENT" '($1 == c ":out_L" || $1 == c ":out_R") && $2 == "->"' "$W/links.tsv")
[ -z "$OUT_LINKS" ] || fail "an engine output is connected: $OUT_LINKS"
ok "outputs of $CLIENT are unconnected"
IN1=$(awk -F'\t' -v c="$CLIENT" '$1 == c ":in_1" && $2 == "<-" { print $3 }' "$W/links.tsv")
grep -qF -f "$W/input-nodes" <<< "$IN1" || fail "IN 1 is not fed by the input device (links: ${IN1:-none})"
ok "IN 1 is fed by $IN1"

WAV=$(command find "$W/songs" -name '*.wav' | head -1)
[ -n "$WAV" ] || fail "no take was written"
# Takes are 32-bit float WAVs, which python's wave module cannot read: ask ffprobe.
SECONDS_LONG=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$WAV")
awk -v s="$SECONDS_LONG" 'BEGIN { exit !(s >= 1.5 && s <= 4) }' \
  || fail "the take is $SECONDS_LONG s long, expected about 2 s"
ok "take written: $(basename "$WAV"), $SECONDS_LONG s"
FLOOR=$(kb call analysis.noiseFloor "{\"trackId\":\"$TRACK\"}" | jq -r .db)
ok "IN 1 noise floor $FLOOR dB"

# A second take with a one-bar count-in from beat 8: the file starts at the pre-roll (4.5 beats =
# 2.25 s at 120 BPM) and the clip at the beat asked for. The click stays unheard: no output is linked.
kb call song.setTempo '{"bpm":120}' > /dev/null
kb call countIn.set '{"bars":1}' > /dev/null
kb call transport.record '{"from":8}' > /dev/null
sleep 5
kb call transport.stop '{}' > /dev/null
sleep 0.5
kb call song.get '{}' > "$W/song.json"
CLIP=$(jq -c --arg t "$TRACK" '.song.tracks[] | select(.id == $t) | .clips | map(select(.start == 8)) | .[0]' "$W/song.json")
[ -n "$CLIP" ] && [ "$CLIP" != null ] || fail "the count-in take did not land at beat 8"
OFFSET=$(jq -r '.takes[.activeTake].offset' <<< "$CLIP")
BEATS=$(jq -r '.length' <<< "$CLIP")
TAKE2="$W/songs/device smoke/$(jq -r '.takes[.activeTake].file' <<< "$CLIP")"
[ -f "$TAKE2" ] || TAKE2=$(command find "$W/songs" -name "$(basename "$TAKE2")" | head -1)
LONG2=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$TAKE2")
awk -v o="$OFFSET" 'BEGIN { exit !(o >= 2.2 && o <= 2.3) }' \
  || fail "the count-in take's pre-roll is $OFFSET s, expected 2.25 s"
# The file must hold the pre-roll and the whole clip (120 BPM: 2 beats a second).
awk -v o="$OFFSET" -v b="$BEATS" -v s="$LONG2" 'BEGIN { exit !(b >= 3 && b <= 8 && s >= o + b / 2 - 0.05) }' \
  || fail "the count-in take is short: file $LONG2 s, pre-roll $OFFSET s, clip $BEATS beats"
ok "count-in take: pre-roll $OFFSET s, clip $BEATS beats, file $LONG2 s"
grep -E 'started driver=|record adjustment' "$W/engine.log" | sed 's/^/engine: /' || true
echo "PASS (logs and the take: $W)"
