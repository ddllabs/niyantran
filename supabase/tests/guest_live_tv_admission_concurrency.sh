#!/usr/bin/env bash
# Runs after guest_live_tv_admission.sql on the disposable SQL fixture database.
set -euo pipefail
container="${1:-niyantran-recovery-db}"
fixture_dir="$(mktemp -d)"
trap 'rm -rf "$fixture_dir"' EXIT

query() {
  docker exec "$container" psql -X -qAt -v ON_ERROR_STOP=1     -U postgres -d niyantran_guest_live_tv_admission_test -c "$1"
}

reset_trials() {
  query "TRUNCATE guest_live_tv_internal.trials;
    UPDATE guest_live_tv_internal.policy
    SET enabled = true, daily_cap_paise = 500, reservation_paise = 500, network_daily_limit = 5"
}

start() {
  query "SET ROLE service_role;
    SELECT public.guest_live_tv_session('$1', true, repeat('a', 64))->>'$2'"
}

browser_a=00000000-0000-4000-8000-000000000001
browser_b=00000000-0000-4000-8000-000000000002

reset_trials
start "$browser_a" expires_at > "$fixture_dir/first" &
pid=$!
start "$browser_a" expires_at > "$fixture_dir/second"
wait "$pid"
test -s "$fixture_dir/first"
cmp "$fixture_dir/first" "$fixture_dir/second"
test "$(query 'SELECT count(*) FROM guest_live_tv_internal.trials')" = 1

reset_trials
start "$browser_a" status > "$fixture_dir/first" &
pid=$!
start "$browser_b" status > "$fixture_dir/second"
wait "$pid"
test "$(sort "$fixture_dir/first" "$fixture_dir/second" | paste -sd ' ' -)" = 'active budget_exhausted'
test "$(query 'SELECT sum(reservation_paise) FROM guest_live_tv_internal.trials')" = 500
echo '  PASS concurrent guest retries and shared budget'
