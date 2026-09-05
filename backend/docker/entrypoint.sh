#!/bin/sh
# Brings the database to the current schema before the API accepts traffic, then
# optionally loads the demo dataset. The seed is written with upserts, so a
# restart re-applies it without duplicating records.
set -e

echo "Applying database migrations..."
npx prisma migrate deploy

if [ "${SEED_ON_START:-true}" = "true" ]; then
  echo "Seeding demo data..."
  node dist/prisma/seed.js
fi

exec "$@"
