#!/bin/sh
# Writes one backup file. The file is not encrypted, so keep it on an encrypted disk. Usage: scripts/backup.sh <owner database address> <file>
set -eu
umask 077
pg_dump --format=custom --no-owner --dbname "$1" --file "$2.part"
mv "$2.part" "$2"
date -u +%Y-%m-%dT%H:%M:%SZ > "$2.time"
echo "Backup written to $2. Keep the MASTER_KEY in a different place. A backup without it cannot open stored passwords or survey links."
