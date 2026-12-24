#!/bin/zsh
# Puts the machine back to a clean start between measured runs: stops what an
# earlier run left behind and clears the transpile cache a run reuses.
# Leaves your own Chrome alone: only browsers a ChromeDriver started, or ones
# carrying WebDriver's flags, are stopped. Pass --dry-run to only list them.

dry=0
[[ "$1" == "--dry-run" ]] && dry=1

descendants() {
  local pid
  for pid in $(pgrep -P "$1"); do
    echo "$pid"
    descendants "$pid"
  done
}

# Never this script or the shell that started it.
ancestors=()
pid=$$
while (( pid > 1 )); do
  ancestors+=("$pid")
  pid=$(ps -o ppid= -p "$pid" | tr -d ' ')
done

# Matched on the executable as well as its arguments, so a shell whose command line merely names these is left alone.
is_kind() {
  local comm=$(ps -o comm= -p "$1" 2>/dev/null)
  case "$2:$comm" in
    node:*node) return 0 ;;
    driver:*chromedriver) return 0 ;;
    # macOS names the app; Linux reports the binary, often lowercase.
    browser:*"Google Chrome"*|browser:*Chromium*|browser:*chrome-headless-shell*) return 0 ;;
    browser:*chrome|browser:*chromium|browser:*chromium-browser) return 0 ;;
  esac
  return 1
}

targets=()
for pid in $(pgrep -f "measure-live.mjs") $(pgrep -f "@wdio/cli/bin/wdio.js") $(pgrep -f "@wdio/local-runner/build/run.js"); do
  is_kind "$pid" node && targets+=("$pid")
done
for pid in $(pgrep -f "chromedriver"); do
  is_kind "$pid" driver && targets+=("$pid" $(descendants "$pid"))
done
# A browser whose ChromeDriver already died: started with WebDriver's flags.
for pid in $(pgrep -f -- "--test-type=webdriver") $(pgrep -f -- "--enable-automation") $(pgrep -f -- "--allow-pre-commit-input"); do
  is_kind "$pid" browser && targets+=("$pid")
done
targets=(${(u)targets})
for a in $ancestors; do targets=(${targets:#$a}); done

if (( ${#targets} )); then
  echo "Leftover processes:"
  for pid in $targets; do
    ps -o pid=,args= -p "$pid" 2>/dev/null | cut -c1-140
  done
else
  echo "Leftover processes: none"
fi

# tsx keeps its cache in os.tmpdir(), which falls back to /tmp where TMPDIR is unset (common on Linux).
tmp_dir="${TMPDIR:-/tmp}"
tsx_cache="${tmp_dir%/}/tsx-$(id -u)"
port_owner=$(lsof -nP -iTCP:3000 -sTCP:LISTEN -t 2>/dev/null)

if (( dry )); then
  echo "Transpile cache: $tsx_cache $([[ -d $tsx_cache ]] && echo present || echo absent)"
  echo "Port 3000: ${port_owner:-free}"
  exit 0
fi

if (( ${#targets} )); then
  kill $targets 2>/dev/null
  sleep 2
  for pid in $targets; do
    kill -0 "$pid" 2>/dev/null && kill -9 "$pid" 2>/dev/null
  done
  echo "Stopped ${#targets} process(es)."
fi

rm -rf "$tsx_cache" && echo "Cleared the transpile cache ($tsx_cache)."

port_owner=$(lsof -nP -iTCP:3000 -sTCP:LISTEN -t 2>/dev/null)
if [[ -n "$port_owner" ]]; then
  echo "Port 3000 is still taken by: $(ps -o args= -p $port_owner | cut -c1-120)"
  exit 1
fi
echo "Port 3000 is free. Ready for a clean run."
