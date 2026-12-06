#!/usr/bin/env bash
# Verifies the SQLite migration set: files are numbered with no gaps, each
# creates a table, and the created table set matches the expected schema.
# Read-only. model-hub uses SQLite only (node:sqlite).
set -euo pipefail

cd "$(dirname "$0")/.."
MIGRATION_DIR="db/migrations"

expected_tables=(
  providers
  model_overlays
  projects
  tokens
  assignments
  usage_events
  health_checks
  admin_audit
  meta
  login_attempts
  documents
  chunks
  provider_keys
  budget_alerts
  model_test_results
  billing_periods
  service_credentials
  users
  organizations
  memberships
  product_access
  sessions
  auth_codes
)

fail=0

files=$(find "$MIGRATION_DIR" -maxdepth 1 -name '*.sql' -exec basename {} \; | sort)
file_count=$(printf '%s\n' "$files" | grep -c '\.sql' || true)

# 1. Sequential numbering NNN starting at 001 with no gaps.
expected_number=1
while IFS= read -r file; do
  number=$(printf '%s' "$file" | grep -oE '^[0-9]{3}' || true)
  wanted=$(printf '%03d' "$expected_number")
  if [ "$number" != "$wanted" ]; then
    echo "FAIL: expected migration number $wanted, got '$file'"
    fail=1
  fi
  expected_number=$((expected_number + 1))
done <<< "$files"

# 2. Each file either creates a table (IF NOT EXISTS), alters an existing one
#    (e.g. 009 adding a column), or rewrites data (023 backfilling the org
#    columns). A pure backfill creates no schema and is still a migration.
while IFS= read -r file; do
  if ! grep -qE 'CREATE TABLE IF NOT EXISTS|ALTER TABLE|UPDATE ' "$MIGRATION_DIR/$file"; then
    echo "FAIL: $file neither creates nor alters a table"
    fail=1
  fi
done <<< "$files"

# 3. Created table set matches the expected tables.
created_tables=$(
  grep -hoE 'CREATE TABLE IF NOT EXISTS [a-z_]+' "$MIGRATION_DIR"/*.sql \
    | awk '{print $NF}' | sort
)
expected_sorted=$(printf '%s\n' "${expected_tables[@]}" | sort)
if [ "$created_tables" != "$expected_sorted" ]; then
  echo "FAIL: created table set does not match expected"
  diff <(printf '%s' "$expected_sorted") <(printf '%s' "$created_tables") || true
  fail=1
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi

echo "OK: sqlite migrations ($file_count files, table set verified)"
