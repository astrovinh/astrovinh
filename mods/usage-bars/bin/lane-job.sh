#!/bin/sh
# Tells the usage-bars All drawer what a job is called, so it can show names, "no output N min" and what is waiting.
# Works on macOS and Linux (plain sh). It writes one small record in $HOME/.claude/lane-jobs/ and removes it when the job ends.
#
#   lane-job.sh run <name> <kind> <log> -- <command> [args...]
#       Runs the command, records it while it runs, passes its exit code on. kind: gate | lane | build | test
#       Example: lane-job.sh run "gate api" gate /tmp/gate-api.log -- bash gate.sh api abc123
#   lane-job.sh wait <name> <kind>        Records a job that is waiting for a slot. Prints a ticket.
#   lane-job.sh clear <ticket>            Removes that waiting record (call it when the job starts or gives up).
#
# Format: docs/case-map-job-records.md. Failing to write a record never stops the job.

dir="$HOME/.claude/lane-jobs"
clean() { printf '%s' "$1" | tr -cd 'A-Za-z0-9 ._-' | cut -c1-24; }

case "$1" in
  run)
    name=$(clean "$2"); kind=$(clean "$3"); log="$4"
    if [ "$5" != "--" ] || [ -z "$6" ]; then echo "usage: lane-job.sh run <name> <kind> <log> -- <command> [args...]" >&2; exit 2; fi
    shift 5
    "$@" &
    pid=$!
    mkdir -p "$dir" 2>/dev/null
    rec="$dir/$pid.job"
    printf 'name=%s\nstate=running\nkind=%s\npid=%s\nstart=%s\nlog=%s\n' "$name" "$kind" "$pid" "$(date +%s)" "$log" > "$rec" 2>/dev/null
    trap 'rm -f "$rec"; kill "$pid" 2>/dev/null' INT TERM HUP
    wait "$pid"
    code=$?
    rm -f "$rec"
    exit "$code"
    ;;
  wait)
    name=$(clean "$2"); kind=$(clean "$3")
    mkdir -p "$dir" 2>/dev/null
    ticket="w$$-$(date +%s)"
    printf 'name=%s\nstate=waiting\nkind=%s\nstart=%s\n' "$name" "$kind" "$(date +%s)" > "$dir/$ticket.job" 2>/dev/null
    echo "$ticket"
    ;;
  clear)
    t=$(printf '%s' "$2" | tr -cd 'A-Za-z0-9-')
    [ -n "$t" ] && rm -f "$dir/$t.job"
    ;;
  *)
    echo "usage: lane-job.sh run|wait|clear ... (see the top of this file)" >&2
    exit 2
    ;;
esac
