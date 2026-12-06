#!/usr/bin/env bash
# Run a CI PostgreSQL command only after its target database accepts TCP queries.
# Usage: .github/psql.sh <container> <user> <database> <psql arguments...>
set -euo pipefail
if [[ "${1:-}" == "--help" ]]; then sed -n '2,3p' "$0" | cut -c3-; exit 0; fi
if [[ $# -lt 4 ]]; then echo "usage: $0 <container> <user> <database> <psql arguments...>" >&2; exit 2; fi

container=$1
user=$2
database=$3
shift 3

# The image's temporary init server accepts sockets before CREATE DATABASE,
# and pg_isready succeeds even for a missing database. Require a real query
# over TCP, which also excludes that temporary server. Keep the CI wait's 60 s budget.
if ! timeout 60s bash -c '
  last_error=""
  report_error() { printf "%s\n" "${last_error:-(no completed probe)}" >&2; exit 1; }
  trap report_error TERM
  until error=$(docker exec --env PGCONNECT_TIMEOUT=5 "$1" sh -ec '\''
    export PGPASSWORD="$POSTGRES_PASSWORD"
    exec psql "$@"
  '\'' -- --host=127.0.0.1 \
    --username="$2" --dbname="$3" --no-password --no-psqlrc --set=ON_ERROR_STOP=1 \
    --tuples-only --no-align --command="SELECT 1" 2>&1 >/dev/null); do
    last_error=$error
    sleep 1
  done
' -- "$container" "$user" "$database"; then
  echo "PostgreSQL database $database in $container did not accept a TCP query within 60 seconds" >&2
  exit 1
fi

# Retry only readiness. A failing migration or assertion must keep its status.
exec docker exec --env PGCONNECT_TIMEOUT=5 "$container" sh -ec '
  export PGPASSWORD="$POSTGRES_PASSWORD"
  exec psql "$@"
' -- --host=127.0.0.1 \
  --username="$user" --dbname="$database" --no-password --no-psqlrc --set=ON_ERROR_STOP=1 "$@"
