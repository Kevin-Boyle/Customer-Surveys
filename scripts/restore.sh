#!/bin/sh
# Restores a backup into an empty database. Usage: scripts/restore.sh <owner database address> <file>
# DATABASE_URL and MASTER_KEY must be set, because the last step uses the tool itself. Stop the tool first.
set -eu
tables=$(psql "$1" -Atc "select count(*) from pg_tables where schemaname='public'")
[ "$tables" = 0 ] || { echo "This database is not empty. Restore into a new database."; exit 1; }
psql "$1" -qv ON_ERROR_STOP=1 <<'SQL'
do $$ declare r text; begin
  foreach r in array array['cs_staff','cs_survey','cs_system'] loop
    if not exists (select 1 from pg_roles where rolname=r) then execute format('create role %I nologin', r); end if;
  end loop;
end $$;
SQL
# Newer Postgres tools write a setting that Postgres 16 does not know. Remove that line from the start of the script.
# The script goes to a private file first, so a backup that cannot be read stops here and changes nothing.
umask 077
sql=$(mktemp)
trap 'rm -f "$sql"' EXIT
pg_restore --no-owner --file "$sql" "$2"
sed -i.old '1,60{/^SET transaction_timeout = 0;$/d;}' "$sql"
rm -f "$sql.old"
psql "$1" -qX --single-transaction -v ON_ERROR_STOP=1 -o /dev/null -f "$sql"
cd "$(dirname "$0")/.."
OWNER_DATABASE_URL="$1" node src/server/migrate.ts
node src/server/after-restore.ts "$(cat "$2.time")"
echo "Restore finished. Open each campaign, check the unclear messages, and then continue the campaign."
