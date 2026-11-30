#!/usr/bin/env bash
# F480: real database sessions racing each other on an open-ended fact-check session (migration 20261201090000), which one
# transaction cannot show:
#   1. two transcribe touches at once, inside the last minute: exactly one extends, minutes_bought rises by 5 once, and the
#      hold equals the new total;
#   2. an extending touch holds its locks while a settle arrives: the settle waits, charges the whole minutes used (never
#      more than minutes_bought) and releases the larger hold;
#   3. a settle holds its locks while an extending touch arrives: the touch finds the session settled, nothing is extended;
#   4. lock order: a third session holds the wallet row, a settle queues for it, then an extending touch arrives. The touch
#      must queue for the wallet too (it takes the wallet before the session row, as settle does); if it took the session
#      row first, the settle and the touch would deadlock;
#   5. the expiry sweep against an extending touch, in both orders (a session that was quiet for over 3 minutes, so the
#      sweep picks it): the money stays right whichever wins;
#   6. the credit epoch row held by another session (a credit conversion, factcheck_video_remove): the touch's credit
#      functions time out with 55P03 after 5 s; the piece is still accepted, the extension is refused as 'insufficient',
#      and a later piece extends.
# Each race is ordered by what the database reports, not by sleeps: a gate (an advisory lock held by a session of this
# script) keeps the first transaction open, holding its locks, until the second is seen waiting for a lock in
# pg_stat_activity; only then is the gate released. Every wait is a bounded poll that fails with a message.
# Run by run.sh right after the factcheck_open_ended fixture passes; it copies that fixture's database (the fixture ends in
# a rollback, so the copy holds the schema and no rows).
set -euo pipefail
container=niyantran-corpus-test-db
template=niyantran_factcheck_open_ended_test
db=niyantran_factcheck_open_ended_race_test
q() { docker exec -i "$container" psql -U postgres -X -v ON_ERROR_STOP=1 -qAt -d "$db" "$@"; }
cleanup() { docker exec "$container" psql -U postgres -q -c "DROP DATABASE IF EXISTS $db WITH (FORCE)" >/dev/null; }
cleanup
work=$(mktemp -d)
trap 'kill $(jobs -p) 2>/dev/null || true; cleanup; rm -rf "$work"' EXIT
docker exec "$container" psql -U postgres -q -c "CREATE DATABASE $db TEMPLATE $template" >/dev/null

U=(00000000-0000-4000-8000-0000000f1a01 00000000-0000-4000-8000-0000000f1a02 00000000-0000-4000-8000-0000000f1a03
   00000000-0000-4000-8000-0000000f1a04 00000000-0000-4000-8000-0000000f1a05 00000000-0000-4000-8000-0000000f1a06
   00000000-0000-4000-8000-0000000f1a07)
q <<SQL
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
INSERT INTO public.app_flags (key, value) VALUES ('livetv_factcheck', '{"enabled":true,"audience":"admin","credits_per_minute":2}');
DO \$\$ DECLARE u uuid; BEGIN
  FOREACH u IN ARRAY ARRAY['$(IFS=,; echo "${U[*]}" | sed "s/,/','/g")']::uuid[] LOOP
    INSERT INTO auth.users (id, email, created_at) VALUES (u, u || '@example.invalid', now());
    PERFORM private.credit_wallet(u);
    PERFORM private.credit_mint(u, 'topup', 1000, now() - interval '1 minute', now() + interval '12 months', 'race:' || u,
      NULL, 'grant', NULL, NULL, NULL);
  END LOOP;
END \$\$;
SQL

# Starts an open-ended session for a user and moves it to 30 s before the end of its first block (a piece then extends);
# with a second argument, the last piece is that many seconds ago. Prints its id.
session() {
  local u=$1 quiet=${2:-1} sid
  sid=$(q -c "SELECT public.factcheck_start('$u', 'vid', 'chan', 'live', NULL, NULL, true, NULL, true) ->> 'session_id'")
  q -c "UPDATE public.factcheck_sessions SET started_at = clock_timestamp() - interval '4 minutes 30 seconds',
        last_activity_at = clock_timestamp() - make_interval(secs => $quiet) WHERE id = '$sid'"
  echo "$sid"
}
fail() { echo "FAIL: $1"; exit 1; }
row() {
  q -c "SELECT s.minutes_bought || ' ' || s.credits_held || ' ' || h.credits || ' ' || s.status || ' ' || coalesce(s.minutes_used::text, '-')
          || ' ' || coalesce(s.credits_charged::text, '-') || ' ' || (h.settled_at IS NOT NULL)
        FROM public.factcheck_sessions s JOIN private.factcheck_hold_keys k ON k.session_id = s.id
        JOIN public.credit_holds h ON h.turn_key = k.turn_key AND h.user_id = s.user_id WHERE s.id = '$1'"
}

# Polls (about 30 s at most) until the SQL returns t.
poll() {
  local label=$1 sql=$2 i
  for i in $(seq 1 300); do
    [ "$(q -c "$sql")" = t ] && return 0
    sleep 0.1
  done
  fail "timed out waiting for: $label"
}
# Is some other backend of this database waiting for a lock while running a statement like the pattern?
waiting() {
  echo "SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()
        AND state = 'active' AND wait_event_type = 'Lock' AND query LIKE '$1')"
}
# Holds an advisory lock in a session of its own until cancelled; prints its pid. The background job's output goes to
# /dev/null, or the caller's command substitution would wait for it to end.
gate() {
  (q >/dev/null 2>&1 <<SQL
BEGIN;
SELECT pg_advisory_xact_lock($1);
SELECT pg_sleep(120);
COMMIT;
SQL
  ) >/dev/null 2>&1 &
  poll "gate $1 to be held" "SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event = 'PgSleep' AND query LIKE 'SELECT pg_sleep(120)%')"
  q -c "SELECT pid FROM pg_stat_activity a WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event = 'PgSleep'
        AND query LIKE 'SELECT pg_sleep(120)%' AND EXISTS (SELECT FROM pg_locks l WHERE l.pid = a.pid AND l.locktype = 'advisory' AND l.objid = $1 AND l.granted)"
}
# Runs SQL in a transaction of its own in the background, output to $work/NAME; with a gate number, it then waits at that
# gate holding its locks. Sets $! for the caller.
txn() {
  local name=$1 sql=$2 at=${3:-}
  (q >"$work/$name" 2>&1 <<SQL
BEGIN;
$sql
${at:+SELECT pg_advisory_xact_lock($at);}
COMMIT;
SQL
  ) &
}
first_line() { grep -v '^$' "$1" | head -1; }

# race NAME FIRST_SQL SECOND_SQL SECOND_PATTERN: FIRST_SQL runs and then waits at the gate with its locks held; SECOND_SQL
# starts once the first is at the gate and must be seen waiting for a lock (a statement matching SECOND_PATTERN) before
# the gate opens. Output: $work/NAME.first and $work/NAME.second.
race() {
  local name=$1 first=$2 second=$3 pattern=$4 gate_pid pf ps
  gate_pid=$(gate 7101)
  txn "$name.first" "$first" 7101; pf=$!
  poll "the first transaction to reach the gate holding its locks" "$(waiting 'SELECT pg_advisory_xact_lock(7101)%')"
  txn "$name.second" "$second"; ps=$!
  poll "the second transaction to wait for a lock" "$(waiting "$pattern")"
  q -c "SELECT pg_cancel_backend($gate_pid)" >/dev/null
  wait "$pf" || { cat "$work/$name.first"; fail "$name: the first transaction failed"; }
  wait "$ps" || { cat "$work/$name.second"; fail "$name: the second transaction failed"; }
}
touch_sql() { echo "SELECT coalesce(r ->> 'extend', r ->> 'reason', 'none') FROM (SELECT public.factcheck_touch('$1', '$2', 'transcribe') AS r) x;"; }
settle_sql() { echo "SELECT (r ->> 'minutes_used') || ' ' || (r ->> 'credits_charged') FROM (SELECT public.factcheck_settle('$1', '$2') AS r) x;"; }

# 1. Two pieces at once inside the last minute: one extension.
S1=$(session "${U[0]}")
race 1 "$(touch_sql "${U[0]}" "$S1")" "$(touch_sql "${U[0]}" "$S1")" '%factcheck_touch(%'
[ "$(first_line "$work/1.first")" = extended ] || fail "two pieces: the first did not extend ($(first_line "$work/1.first"))"
[ "$(first_line "$work/1.second")" = none ] || fail "two pieces: the second answered $(first_line "$work/1.second"), not a plain accept"
[ "$(row "$S1")" = '10 20.0000 20.0000 active - - false' ] || fail "two pieces: session and hold are $(row "$S1"), not 10 minutes, 20 and 20"
echo '  concurrency ok - two pieces at once in the last minute extended once: 10 minutes, hold 20'

# 2. An extending piece holds its locks; a stop arrives, waits, and charges the whole minutes used.
S2=$(session "${U[1]}")
race 2 "$(touch_sql "${U[1]}" "$S2")" "$(settle_sql "${U[1]}" "$S2")" '%factcheck_settle(%'
[ "$(first_line "$work/2.first")" = extended ] || fail "touch then stop: the touch did not extend ($(first_line "$work/2.first"))"
[ "$(first_line "$work/2.second")" = '5 10.0000' ] || fail "touch then stop: the charge was $(first_line "$work/2.second"), not 5 minutes, 10 credits"
[ "$(row "$S2")" = '10 20.0000 20.0000 settled 5 10.0000 true' ] || fail "touch then stop: $(row "$S2")"
[ "$(q -c "SELECT balance FROM public.credit_wallets WHERE user_id = '${U[1]}'")" = 990.0000 ] || fail 'touch then stop: wrong balance'
echo '  concurrency ok - a stop during an extending piece waits, charges 5 whole minutes of the 10 bought and releases the hold of 20'

# 3. A stop holds its locks; an extending piece arrives and finds the session settled.
S3=$(session "${U[2]}")
race 3 "$(settle_sql "${U[2]}" "$S3")" "$(touch_sql "${U[2]}" "$S3")" '%factcheck_touch(%'
[ "$(first_line "$work/3.first")" = '5 10.0000' ] || fail "stop then touch: the charge was $(first_line "$work/3.first")"
[ "$(first_line "$work/3.second")" = settled ] || fail "stop then touch: the touch answered $(first_line "$work/3.second"), not settled"
[ "$(row "$S3")" = '5 10.0000 10.0000 settled 5 10.0000 true' ] || fail "stop then touch: $(row "$S3")"
echo '  concurrency ok - a piece during a stop finds the session settled and extends nothing'

# 4. Lock order: the wallet is held by a third session, a stop queues for it, then an extending piece arrives.
S4=$(session "${U[3]}")
g=$(gate 7104)
txn 4.wallet "SELECT 1 FROM public.credit_wallets WHERE user_id = '${U[3]}' FOR UPDATE;" 7104; pw=$!
poll "the wallet holder to reach its gate" "$(waiting 'SELECT pg_advisory_xact_lock(7104)%')"
txn 4.stop "$(settle_sql "${U[3]}" "$S4")"; pst=$!
poll "the stop to queue for the wallet" "$(waiting '%factcheck_settle(%')"
txn 4.touch "$(touch_sql "${U[3]}" "$S4")"; ptc=$!
poll "the piece to wait for a lock" "$(waiting '%factcheck_touch(%')"
q -c "SELECT pg_cancel_backend($g)" >/dev/null
wait "$pw" || fail 'lock order: the wallet holder failed'
wait "$pst" || { cat "$work/4.stop"; fail 'lock order: the stop failed (a deadlock?)'; }
wait "$ptc" || { cat "$work/4.touch"; fail 'lock order: the piece failed (a deadlock?)'; }
# Both queue for the wallet; whichever the database lets through first, both finish and the money is right.
[ "$(first_line "$work/4.stop")" = '5 10.0000' ] || fail "lock order: the charge was $(first_line "$work/4.stop")"
case "$(first_line "$work/4.touch") / $(row "$S4")" in
  'settled / 5 10.0000 10.0000 settled 5 10.0000 true' | 'extended / 10 20.0000 20.0000 settled 5 10.0000 true') ;;
  *) fail "lock order: the piece answered $(first_line "$work/4.touch"), the session is $(row "$S4")" ;;
esac
echo "  concurrency ok - a piece and a stop both queued for the wallet: no deadlock, the stop charges 5 minutes, the hold is released (piece: $(first_line "$work/4.touch"))"

# 5. The sweep. The sessions were quiet for 200 s, so the sweep's own pick finds them. (a) The sweep holds its locks and an
# extending piece arrives: settled, nothing extended. (b) An extending piece holds its locks and the sweep arrives: the sweep
# picked the session from what it read before the piece committed, waits, and settles it at once, charging the whole minutes
# used, at most the minutes bought, and releasing the larger hold. The money is right either way.
S5=$(session "${U[4]}" 200)
race 5 "SELECT public.factcheck_settle_expired();" "$(touch_sql "${U[4]}" "$S5")" '%factcheck_touch(%'
[ "$(first_line "$work/5.second")" = settled ] || fail "sweep then piece: the piece answered $(first_line "$work/5.second")"
[ "$(row "$S5")" = '5 10.0000 10.0000 settled 2 4.0000 true' ] || fail "sweep then piece: $(row "$S5")"
S6=$(session "${U[5]}" 200)
race 6 "$(touch_sql "${U[5]}" "$S6")" "SELECT public.factcheck_settle_expired();" '%factcheck_settle_expired(%'
[ "$(first_line "$work/6.first")" = extended ] || fail "piece then sweep: the piece did not extend ($(first_line "$work/6.first"))"
[ "$(row "$S6")" = '10 20.0000 20.0000 settled 5 10.0000 true' ] || fail "piece then sweep: $(row "$S6")"
echo '  concurrency ok - the sweep and an extending piece, both orders: charged whole minutes (2, then 5), never above minutes bought, the hold released'

# 6. The credit epoch row is held: the piece is accepted after the 5 s lock timeout, the extension refused; then it extends.
S7=$(session "${U[6]}")
g=$(gate 7106)
txn 6.epoch "SELECT 1 FROM private.credit_epoch WHERE id FOR UPDATE;" 7106; pe=$!
poll "the epoch holder to reach its gate" "$(waiting 'SELECT pg_advisory_xact_lock(7106)%')"
txn 6.touch "$(touch_sql "${U[6]}" "$S7")"; pt=$!
wait "$pt" || { cat "$work/6.touch"; q -c "SELECT pg_cancel_backend($g)" >/dev/null; fail 'epoch held: the piece failed instead of being accepted'; }
q -c "SELECT pg_cancel_backend($g)" >/dev/null
wait "$pe" || fail 'epoch held: the holder failed'
[ "$(first_line "$work/6.touch")" = insufficient ] || fail "epoch held: the piece answered $(first_line "$work/6.touch"), not insufficient"
[ "$(row "$S7")" = '5 10.0000 10.0000 active - - false' ] || fail "epoch held: $(row "$S7")"
[ "$(q -c "$(touch_sql "${U[6]}" "$S7")")" = extended ] || fail 'epoch released: the next piece did not extend'
echo '  concurrency ok - with the credit epoch row held, a piece is accepted after the lock timeout and not extended; the next one extends'
