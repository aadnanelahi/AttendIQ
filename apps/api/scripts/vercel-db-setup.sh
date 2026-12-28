#!/bin/sh
# Runs during the Vercel build: syncs the database schema and loads the demo data.
# Uses the direct (unpooled) connection for schema changes when one is provided
# (Neon on Vercel sets DATABASE_URL_UNPOOLED).
set -e
if [ -z "$DATABASE_URL" ]; then
  echo "DATABASE_URL is not set - connect a Postgres database to this Vercel project." >&2
  exit 1
fi
# Stop before touching anything if access tokens could be forged. The current deployment keeps running.
case "$JWT_SECRET" in
  ""|dev-secret-change-me|change-me-in-production)
    echo "JWT_SECRET is missing or still an example value. Set a long random one in this Vercel project, then redeploy." >&2
    exit 1 ;;
esac
DIRECT_URL="${DATABASE_URL_UNPOOLED:-${POSTGRES_URL_NON_POOLING:-$DATABASE_URL}}"
cd ../../packages/db
DATABASE_URL="$DIRECT_URL" pnpm exec prisma db push --skip-generate
DATABASE_URL="$DIRECT_URL" pnpm run seed

# Schema sync uses `prisma db push`; the seed is idempotent (safe on every deploy).
