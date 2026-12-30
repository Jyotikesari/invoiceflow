#!/bin/sh
set -eu

# A fresh local signing key avoids requiring or baking in any credentials.
JWT_SECRET=$(node -p "require('node:crypto').randomBytes(32).toString('hex')")
export JWT_SECRET
exec "$@"
