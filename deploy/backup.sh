#!/bin/sh
# Sauvegarde quotidienne de la base Supabase (l'offre gratuite n'en fait aucune).
# Une archive par jour dans /backups, les plus anciennes sont supprimées.
# Restauration : pg_restore --clean --if-exists --no-owner -d "<url de la base>" <fichier>
set -u

KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
INTERVAL="${BACKUP_INTERVAL_SECONDS:-86400}"

if [ -z "${SUPABASE_DB_URL:-}" ]; then
  echo "SUPABASE_DB_URL absente : aucune sauvegarde ne sera faite."
  exec sleep infinity
fi

while true; do
  file="/backups/click-to-deliver-$(date -u +%Y-%m-%d).dump"
  tmp="$file.partial"
  # Seules les données de l'application et les comptes utilisateurs sont sauvegardés.
  if pg_dump "$SUPABASE_DB_URL" --format=custom --no-owner --no-privileges \
       --schema=public --schema=auth --file="$tmp" && [ -s "$tmp" ]; then
    mv "$tmp" "$file"
    echo "$(date -u +%FT%TZ) sauvegarde faite : $file ($(du -h "$file" | cut -f1))"
    find /backups -name 'click-to-deliver-*.dump' -mtime "+$KEEP_DAYS" -delete
  else
    rm -f "$tmp"
    echo "$(date -u +%FT%TZ) ECHEC de la sauvegarde" >&2
  fi
  sleep "$INTERVAL"
done
