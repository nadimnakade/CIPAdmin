#!/usr/bin/env bash
# Interactive deploy menu (Git Bash on Windows):
#   1) Publish SQL      - run the deploy scripts against a server, then DEPLOY-CHECK
#   2) Publish API      - clean dotnet publish of the backend (PathBase pinned)
#   3) Publish frontend - typecheck + gates + vite build for /CIPadmin/ (publish/frontend)
#   4) Publish both    - full clean build + zip (delegates to build-deploy.sh)
#   5) Exit
#
# Passwords are read with a hidden prompt and passed to sqlcmd via SQLCMDPASSWORD,
# so they never appear in the process list or in this script.
set -uo pipefail

cd "$(dirname "$0")/../.." || exit 1   # Backend/sql/ -> CIPAdmin/
ROOT="$(pwd)"
SQLCMD="${SQLCMD:-$(command -v sqlcmd 2>/dev/null || echo "/c/Program Files/Microsoft SQL Server/Client SDK/ODBC/170/Tools/Binn/sqlcmd")}"

# Same order as build-deploy.sh / DEPLOY.md. Every script is idempotent.
SQL_FILES=(
  Database/schema.sql
  Backend/sql/USER-SINGLE-SESSION.sql
  Backend/sql/TBL_CIP_APP_SETTINGS.sql
  Backend/sql/CIBIL-PULL-LOG.sql
  Backend/sql/APPLICATION-MODULES-MENU.sql
  Backend/sql/PUNCHIN-MENU.sql
  Backend/sql/AUTHENTICATOR-ADMIN-MENU.sql
  Backend/sql/ERROR-LOG.sql
  Backend/sql/ERROR-LOG-MENU.sql
  Backend/sql/LIMIT-REQUEST-DEDUPE.sql
  Backend/sql/CIBIL-DEDUPE-FAILED.sql
)

publish_sql() {
  local SRV DB USR ok f
  read -rp "SQL server (e.g. tcp:YOUR-SQL-HOST,1433): " SRV
  [ -n "$SRV" ] || { echo "no server given - cancelled"; return 1; }
  read -rp "Database [CIP]: " DB; DB="${DB:-CIP}"
  read -rp "SQL user [sa]: " USR; USR="${USR:-sa}"
  read -rsp "SQL password: " SQLCMDPASSWORD; echo
  export SQLCMDPASSWORD
  read -rp "Type 'yes' to run ${#SQL_FILES[@]} scripts against $DB on $SRV: " ok
  [ "$ok" = "yes" ] || { echo "cancelled"; return 1; }

  for f in "${SQL_FILES[@]}"; do
    echo "== $f"
    "$SQLCMD" -S "$SRV" -d "$DB" -U "$USR" -C -b -h -1 -W -l 30 -i "$ROOT/$f" \
      || { echo "FAILED at $f - stop and do not copy the package" >&2; return 1; }
  done

  echo "== DEPLOY-CHECK (every row should say 'present' / no MISSING)"
  "$SQLCMD" -S "$SRV" -d "$DB" -U "$USR" -C -b -h -1 -W -l 30 -i "$ROOT/Backend/sql/DEPLOY-CHECK.sql" \
    || { echo "DEPLOY-CHECK failed" >&2; return 1; }
  echo "SQL publish finished."
}

publish_api() {
  echo "==> stopping any running backend (frees CIPAdmin.Backend.exe)"
  taskkill //F //IM CIPAdmin.Backend.exe >/dev/null 2>&1 || true

  echo "==> backend publish"
  rm -rf "$ROOT/publish/backend"
  (cd "$ROOT/Backend" && dotnet publish -c Release -o "$ROOT/publish/backend") || { echo "dotnet publish failed" >&2; return 1; }

  echo "==> pinning production-only settings"
  python - "$ROOT/publish/backend/appsettings.json" <<'PY' || return 1
import json, sys
p = sys.argv[1]
cfg = json.load(open(p, encoding="utf-8"))
cfg["PathBase"] = "/CIPAdmin_API"
cfg.setdefault("Swagger", {})["Enabled"] = False
json.dump(cfg, open(p, "w", encoding="utf-8"), indent=2)
print("  PathBase =", cfg["PathBase"], "| Swagger.Enabled =", cfg["Swagger"]["Enabled"])
PY
  echo "API publish finished: publish/backend"
}

publish_frontend() {
  echo "==> frontend typecheck + gates + build (base /CIPadmin/, api /CIPAdmin_API)"
  cd "$ROOT/Frontend" || return 1
  ./node_modules/.bin/tsc -b --force || return 1
  node tools/check-contrast.mjs || return 1
  node tools/check-nav-active.mjs || return 1
  node tools/check-bsa-upload.mjs || return 1
  node tools/check-request-dedupe.mjs || return 1
  rm -rf dist
  MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' VITE_BASE=/CIPadmin/ VITE_API_BASE=/CIPAdmin_API \
    ./node_modules/.bin/vite build || return 1
  MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' VITE_BASE=/CIPadmin/ VITE_API_BASE=/CIPAdmin_API \
    node tools/check-dist.mjs || return 1
  cd "$ROOT" || return 1

  echo "==> refresh publish/frontend"
  rm -rf "$ROOT/publish/frontend"
  mkdir -p "$ROOT/publish/frontend"
  cp -r "$ROOT/Frontend/dist/." "$ROOT/publish/frontend/"
  cp "$ROOT/Frontend/public/web.config" "$ROOT/publish/frontend/web.config" 2>/dev/null || true
  echo "Frontend publish finished: publish/frontend"
}

publish_both() {
  bash "$ROOT/Backend/sql/build-deploy.sh"
}

while true; do
  echo
  echo "=== CIPAdmin deploy menu ==="
  echo " 1) Publish SQL (run deploy scripts on a server)"
  echo " 2) Publish API (backend)"
  echo " 3) Publish frontend (SPA)"
  echo " 4) Publish both API + frontend (clean build + zip)"
  echo " 5) Exit"
  read -rp "Choose [1-5]: " choice
  case "$choice" in
    1) publish_sql ;;
    2) publish_api ;;
    3) publish_frontend ;;
    4) publish_both ;;
    5) exit 0 ;;
    *) echo "invalid choice" ;;
  esac
  status=$?
  [ "$status" -eq 0 ] || echo "(option $choice ended with status $status)"
done
