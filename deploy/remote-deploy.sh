#!/usr/bin/env bash
# Zero-downtime deploy, run ON the VPS. .github/workflows/deploy.yml pipes the
# exported runtime env, then this file, into `ssh vps 'bash -s -- PHASE'`:
#
#   preflight  before the upload: drop stale releases, refuse if the disk is short
#   deploy     unpack .persist/incoming/RELEASE_ID.tgz into releases/RELEASE_ID,
#              install, db push and seed while the old release keeps serving,
#              health-check the new one beside it, then switch
#   rollback   switch back to the previous release (no upload, no db push)
#
# The running app is stopped only after a fully prepared release has passed a
# health check, and if the new release fails after the switch the old one is
# started again. docs/scaling.md ("Deploys") explains both switch modes.
#
# Layout, all inside DEPLOY_PATH (the deploy user can write nowhere else):
#   releases/<sha>-<run>-<attempt>/   one build each; current -> the live one
#   public/uploads storage private-uploads var
#                                     data, symlinked into every release
#   .persist/next-cache/images        Next's image cache, shared by releases
#   .persist/previous                 the rollback target
#   .well-known/                      served by nginx from the vhost root
#
# Everything is a function and `main` is the last line, so bash has read the
# whole file before anything runs.
set -euo pipefail

# Set in init(), after load_node_path has sourced the user's shell profiles.
init() {
  D="${DEPLOY_PATH:?}"
  RELEASES="$D/releases"
  PERSIST="$D/.persist"
  SLOTS="${DEPLOY_SLOTS:-1}"
  HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-120}" # seconds; also how long one app may take to come back
  HEALTH_INTERVAL="${HEALTH_INTERVAL:-3}"
  STANDBY_OFFSET=100                      # standby check on APP_PORT+100 and BACKEND_PORT+100
  GIB=1073741824
  # The app tree the pre-release deploys left directly in DEPLOY_PATH. Deleted
  # by name once a release is live (.next is swapped for a link first). Data
  # (public/, storage/, private-uploads/, var/, .well-known/) is never listed.
  LEGACY="node_modules src backend shared authentication database scripts package.json package-lock.json next.config.ts tsconfig.json .npmrc ecosystem.config.js"
  failed_release="" # a new release that can still be thrown away
  temp_names=""     # PM2 apps started only for a health check
  standby_secs=0    # how long the new release took to pass on the standby ports
  probe_body="$(mktemp)"
}

say() { printf '%s\n' "$*"; }
die() { say "ERROR: $*"; exit 1; }

# Low CPU and disk priority for the heavy steps: the live release shares the box.
low() {
  if command -v ionice >/dev/null 2>&1; then nice -n 10 ionice -c2 -n7 "$@"; else nice -n 10 "$@"; fi
}

check_settings() {
  case "$D" in
    /*/htdocs/*) ;;
    *) die "refusing an unexpected DEPLOY_PATH: $D" ;;
  esac
  : "${APP_PORT:?}" "${BACKEND_PORT:?}"
  local v
  for v in NEXT_INSTANCES BACKEND_INSTANCES; do
    case "${!v:-1}" in
      *[!0-9]* | 0) die "$v must be a positive whole number, not '${!v}'." ;;
    esac
  done
  case "$SLOTS" in
    1) ;;
    2) [ "${NEXT_INSTANCES:-1}" = 1 ] || die "DEPLOY_SLOTS=2 runs one Next.js process per slot; set NEXT_INSTANCES to 1." ;;
    *) die "DEPLOY_SLOTS must be 1 or 2, not '$SLOTS'." ;;
  esac
}

load_node_path() {
  set +u
  local site_home="${DEPLOY_PATH%%/htdocs/*}" profile

  for profile in /etc/profile "$HOME/.profile" "$HOME/.bash_profile" "$HOME/.bashrc"; do
    if [ -r "$profile" ]; then
      . "$profile" >/dev/null 2>&1 || true
    fi
  done

  for profile in "$site_home/.nvm/nvm.sh" "$HOME/.nvm/nvm.sh" /usr/local/nvm/nvm.sh; do
    if [ -s "$profile" ]; then
      . "$profile"
      nvm use 20 >/dev/null 2>&1 || nvm install 20 >/dev/null 2>&1 || nvm use --lts >/dev/null 2>&1 || true
    fi
  done

  export PATH="$site_home/.npm-global/bin:$site_home/.local/bin:$HOME/.npm-global/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:/snap/bin:$PATH"
  set -u

  command -v npm >/dev/null 2>&1 || die "npm was not found on the VPS SSH PATH. Install Node.js 20 for this SSH user or add npm to PATH."
  # Through a function that closes fd 9: pm2 may start its daemon here, and a
  # daemon that inherited the deploy lock would hold it until the next reboot.
  PM2="pm2_run"
  if command -v pm2 >/dev/null 2>&1; then
    pm2_run() { command pm2 "$@" 9>&-; }
  else
    pm2_run() { npx --yes pm2 "$@" 9>&-; }
  fi
}

# ---------------------------------------------------------------- PM2 -------

# ours: names of the apps this script manages (ibgram-nextjs*, ibgram-backend*).
# paths: the script path of every PM2 app, ours or not.
pm2_query() {
  { $PM2 jlist 2>/dev/null || true; } | node -e '
    let raw = "";
    process.stdin.on("data", (d) => (raw += d)).on("end", () => {
      let list = [];
      try { list = JSON.parse(raw.slice(raw.indexOf("["))); } catch {}
      for (const p of list) {
        if (process.argv[1] === "paths") console.log((p.pm2_env && p.pm2_env.pm_exec_path) || "");
        else if (/^ibgram-(nextjs|backend)(-|$)/.test(p.name)) console.log(p.name);
      }
    });' "$1"
}

# SET_ENV = the env overrides that make ecosystem.config.js describe one app set:
#   main     the live apps on the real ports (DEPLOY_SLOTS=1)
#   standby  one Next.js + backend on APP_PORT+100 / BACKEND_PORT+100
#   a, b     the two slots of DEPLOY_SLOTS=2 (ports +0 and +1), each Next.js
#            talking to its own slot's backend
set_env() {
  local b
  case "$1" in
    main) SET_ENV=(PM2_NAME_SUFFIX=) ;;
    standby)
      b=$((BACKEND_PORT + STANDBY_OFFSET))
      SET_ENV=(PM2_NAME_SUFFIX=-standby "APP_PORT=$((APP_PORT + STANDBY_OFFSET))" "BACKEND_PORT=$b"
        NEXT_INSTANCES=1 BACKEND_INSTANCES=1 "BACKEND_URL=http://127.0.0.1:$b") ;;
    a) SET_ENV=(PM2_NAME_SUFFIX= NEXT_INSTANCES=1 "BACKEND_URL=http://127.0.0.1:$BACKEND_PORT") ;;
    b)
      b=$((BACKEND_PORT + 1))
      SET_ENV=(PM2_NAME_SUFFIX=-2 "APP_PORT=$((APP_PORT + 1))" "BACKEND_PORT=$b"
        NEXT_INSTANCES=1 "BACKEND_URL=http://127.0.0.1:$b") ;;
  esac
}

# apps_of DIR SET: "name port" for each app DIR's ecosystem file declares for SET.
apps_of() {
  set_env "$2"
  env "${SET_ENV[@]}" RELEASE_DIR="$1" node -e '
    for (const a of require(process.argv[1]).apps) console.log(a.name + " " + a.env.PORT)' "$1/ecosystem.config.js"
}

# set_ports DIR SET: NEXT_PORTS (array) and BACK_PORT of that set.
set_ports() {
  local name port
  NEXT_PORTS=()
  BACK_PORT=""
  while read -r name port; do
    case "$name" in
      ibgram-backend*) BACK_PORT="$port" ;;
      *) NEXT_PORTS+=("$port") ;;
    esac
  done <<<"$(apps_of "$1" "$2")"
}

# pm2_start DIR SET [NAMES]: start SET's apps (or only NAMES, comma-separated) from DIR.
pm2_start() {
  local names="${3:-}"
  [ -n "$names" ] || names="$(apps_of "$1" "$2" | cut -d' ' -f1 | paste -sd, -)"
  set_env "$2"
  # A subshell with exports: `env` cannot run the pm2_run function.
  (export "${SET_ENV[@]}" RELEASE_DIR="$1"; $PM2 start "$1/ecosystem.config.js" --only "$names")
}

pm2_delete() {
  local name
  for name in "$@"; do $PM2 delete "$name" >/dev/null 2>&1 || true; done
}

# drop_others NAME...: delete every app of ours that is not named here.
drop_others() {
  local name
  for name in $(pm2_query ours); do
    case " $* " in *" $name "*) ;; *) pm2_delete "$name" ;; esac
  done
}

show_logs() {
  local name
  $PM2 list || true
  for name in "$@"; do
    say "--- $name (last 80 lines) ---"
    $PM2 logs "$name" --lines 80 --nostream || true
  done
}

# A real port can be held by a stray process (a manual `next start`): the old
# deploy freed it the same way. Never used on the standby or slot ports.
free_port() {
  if command -v fuser >/dev/null 2>&1; then fuser -k "$1/tcp" >/dev/null 2>&1 || true; fi
}

port_free() {
  local rc=0
  curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$1/" || rc=$?
  [ "$rc" -eq 7 ]   # 7 = nothing accepted the connection
}

# ------------------------------------------------------------- health -------

probe() {
  curl -s -o "$probe_body" -w '%{http_code}' --max-time 10 "$1" 2>/dev/null || true
}

redirect_or_ok() {
  case "$1" in 200 | 301 | 302 | 303 | 307 | 308) return 0 ;; *) return 1 ;; esac
}

# The page renders, and /api/auth/me reaches a backend (401 = signed out).
next_ok() {
  local code
  code="$(probe "http://127.0.0.1:$1/")"
  redirect_or_ok "$code" || return 1
  # Another site on this box once answered on IBGram's port.
  if grep -qi BoardPeFocus "$probe_body"; then
    say "Port $1 is serving BoardPeFocus, not IB Gram."
    return 1
  fi
  code="$(probe "http://127.0.0.1:$1/api/auth/me/")"
  [ "$code" = 200 ] || [ "$code" = 401 ]
}

backend_ok() { [ "$(probe "http://127.0.0.1:$1/health")" = 200 ]; }

# wait_healthy BACKEND_PORT NEXT_PORT...: two good rounds in a row within HEALTH_TIMEOUT.
wait_healthy() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) good=0 port ok
  while [ "$SECONDS" -lt "$deadline" ]; do
    ok=1
    backend_ok "$1" || ok=0
    for port in "${@:2}"; do
      [ "$ok" = 0 ] || next_ok "$port" || ok=0
    done
    if [ "$ok" = 1 ]; then
      good=$((good + 1))
      [ "$good" -lt 2 ] || return 0
    else
      good=0
    fi
    sleep "$HEALTH_INTERVAL"
  done
  return 1
}

# wait_up next|backend PORT [SECONDS]: until that one app answers.
wait_up() {
  local deadline=$((SECONDS + ${3:-$HEALTH_TIMEOUT}))
  until "$1_ok" "$2"; do
    [ "$SECONDS" -lt "$deadline" ] || return 1
    sleep 1
  done
}

# The site as a visitor gets it: through this box's nginx, cache bypassed by
# an ibgram_ cookie. DEPLOY_SLOTS=2 with a vhost that still proxies one port
# would otherwise pass every port check and leave the site dark.
public_ok() {
  local host code tries=5
  host="$(basename "$D")"
  while [ "$tries" -gt 0 ]; do
    code="$(curl -sk -o /dev/null -w '%{http_code}' --max-time 10 -b ibgram_smoke=1 \
      --resolve "$host:443:127.0.0.1" "https://$host/" 2>/dev/null || true)"
    redirect_or_ok "$code" && return 0
    tries=$((tries - 1))
    sleep 2
  done
  say "nginx answers $code for https://$host/: does the vhost upstream list both slot ports (docs/scaling.md)?"
  return 1
}

# ------------------------------------------------------------ release -------

# The release serving now: current's target, else the pre-release layout.
active_dir() {
  if [ -L "$D/current" ]; then
    say "$D/$(readlink "$D/current")"
  elif [ -f "$D/.next/BUILD_ID" ] && [ ! -L "$D/.next" ]; then
    say "$D"
  fi
}

previous_dir() {
  local id
  id="$(cat "$PERSIST/previous" 2>/dev/null || true)"
  if [ -n "$id" ] && [ -f "$RELEASES/$id/.next/BUILD_ID" ]; then say "$RELEASES/$id"; fi
}

# point_current DIR: re-point DEPLOY_PATH/current (an atomic rename), or drop
# it when DIR is the pre-release layout.
point_current() {
  if [ "$1" = "$D" ]; then
    rm -f "$D/current"
  else
    ln -sfn "releases/$(basename "$1")" "$D/current.new"
    mv -Tf "$D/current.new" "$D/current"
  fi
}

# prune_releases KEEP...: delete every other release that no PM2 app runs from.
prune_releases() {
  local dir keep in_use
  in_use="$(pm2_query paths)"
  for dir in "$RELEASES"/*; do
    [ -d "$dir" ] || continue
    for keep in "$@"; do [ "$dir" != "$keep" ] || continue 2; done
    if grep -qF "$dir/" <<<"$in_use"; then
      say "Kept release $(basename "$dir"): a PM2 app still runs from it."
      continue
    fi
    say "Removing release $(basename "$dir")"
    low rm -rf "$dir"
  done
}

# The data every release reads and writes through relative paths
# (process.cwd()), linked to the one place it has always lived.
link_data() {
  local r="$1" p
  mkdir -p "$D/public/uploads" "$D/storage/private" "$D/private-uploads" "$D/var" \
    "$PERSIST/next-cache/images" "$r/public" "$r/.next/cache"
  for p in public/uploads storage private-uploads var; do
    rm -rf "${r:?}/$p"
    ln -s "$D/$p" "$r/$p"
  done
  # Resized images are keyed by URL, width, quality and format, so a new build
  # can reuse them. The rest of .next/cache (data cache) stays per release: its
  # entries can hold rows shaped by the old schema.
  rm -rf "$r/.next/cache/images"
  ln -s "$PERSIST/next-cache/images" "$r/.next/cache/images"
  # The Search Console key file's default location (src/lib/gsc/credentials.ts).
  if [ -e "$D/Iamuseragent.json" ]; then ln -sfn "$D/Iamuseragent.json" "$r/Iamuseragent.json"; fi
  # Pages saved from the console (wizard, editor, generator queue) are written
  # here as well as to the database. Kept in var/ so a deploy does not swap it
  # for git's copy (an empty list). Seeded once, from the live release's copy.
  local store="src/lib/generated-pages/generated-pages.local.json" kept="$D/var/generated-pages.local.json" live
  if [ ! -e "$kept" ]; then
    live="$(active_dir)"
    if [ -n "$live" ] && [ -f "$live/$store" ]; then cp -L "$live/$store" "$kept"; else printf '[]\n' >"$kept"; fi
  fi
  [ -f "$r/$store" ] || printf '[]\n' >"$r/$store"
  if [ "$(tr -d '[:space:]' <"$r/$store")" != "[]" ]; then
    say "WARNING: git's $store is not empty. The server keeps its own copy in var/, so merge those pages into $kept by hand."
  fi
  rm -f "$r/$store"
  ln -s "$kept" "$r/$store"
}

install_modules() {
  local from="$1" to="$2"
  if [ -n "$from" ] && [ -d "$from/node_modules" ] && cmp -s "$from/package-lock.json" "$to/package-lock.json"; then
    say "package-lock.json is unchanged: hard-linking node_modules from the live release."
    low cp -al "$from/node_modules" "$to/node_modules"
    # Hard links share file contents with the live release, so the generated
    # Prisma client has to be new files, never an in-place rewrite of its own.
    rm -rf "$to/node_modules/.prisma"
  else
    say "package-lock.json changed: installing dependencies..."
    (cd "$to" && low npm ci --include=dev --legacy-peer-deps)
  fi
}

sync_schema() (
  cd "$1"
  if [ -n "$(find database/prisma/migrations -mindepth 1 -maxdepth 1 -type d -print -quit 2>/dev/null)" ]; then
    say "Running Prisma migrations..."
    npx --no-install prisma migrate deploy --schema database/prisma/schema.prisma
  else
    # No migration history in this repo, so the schema is synced with `db push`.
    # No --accept-data-loss on purpose: `db push` then refuses to drop a column
    # or table, so a destructive diff fails the deploy instead of eating live
    # data. The old release keeps serving meanwhile, so a schema change must be
    # additive: drops and renames ship in a later deploy.
    say "Pushing the Prisma schema..."
    npx --no-install prisma db push --skip-generate --schema database/prisma/schema.prisma
  fi
)

# Tabs opened before a deploy keep asking for their own build's lazily loaded
# chunks. Copy the outgoing build's files in beside the new build's, never over
# them. Only the outgoing build's own files (static-own.txt), so each release
# carries one build back rather than every build ever deployed.
merge_static() {
  local from="$1" to="$2"
  [ -n "$from" ] && [ "$from" != "$to" ] && [ -d "$from/.next/static" ] || return 0
  local files=(.)
  [ ! -f "$from/.next/static-own.txt" ] || files=(-T "$from/.next/static-own.txt")
  tar -C "$from/.next/static" -cf - "${files[@]}" | tar -C "$to/.next/static" -xf - --skip-old-files ||
    say "WARNING: could not copy the previous build's static files; tabs opened before this deploy may need a reload."
}

# Files nginx may serve straight from the vhost root rather than through Next:
# /.well-known/ always (CloudPanel), and /_next/static/ or /images/ when the
# vhost aliases them into $D (DEPLOYMENT.md's vhost does). Never touches uploads.
publish_root_files() {
  local target="$1"
  if [ -d "$target/public/well-known" ]; then
    mkdir -p "$D/.well-known" && cp -a "$target/public/well-known/." "$D/.well-known/"
  fi
  tar -C "$target/public" --exclude=./uploads -cf - . | tar -C "$D/public" -xf - ||
    say "WARNING: could not refresh $D/public."
}

# Delete the app tree the pre-release deploys left in DEPLOY_PATH, by name.
remove_legacy() {
  local entry in_use
  # $D/.next becomes a link to the live build in one rename, so a vhost alias
  # to $D/.next/static/ never sees a missing folder for longer than that.
  if [ -d "$D/.next" ] && [ ! -L "$D/.next" ]; then mv "$D/.next" "$D/.next.legacy"; fi
  [ -e "$D/.next" ] || [ -L "$D/.next" ] || ln -s current/.next "$D/.next"
  in_use="$(pm2_query paths)"
  # scripts/platform/agent.mjs (ibgram-platform-agent) imports from src/.
  if grep -qF "$D/scripts/" <<<"$in_use"; then in_use+=$'\n'"$D/src/"; fi
  for entry in .next.legacy $LEGACY; do
    [ -e "$D/$entry" ] && [ ! -L "$D/$entry" ] || continue
    if grep -qF "$D/$entry/" <<<"$in_use"; then
      say "Kept $entry: a PM2 app outside this deploy still runs from it. Restart that app from $D/current/ and the next deploy removes it."
      continue
    fi
    low rm -rf "${D:?}/$entry"
  done
}

# Best effort: without rotation PM2's logs grow until the disk Postgres shares
# is full. Configured once; values set by hand later are left alone.
setup_logrotate() {
  case "$($PM2 jlist 2>/dev/null || true)" in
    *'"name":"pm2-logrotate"'*) return 0 ;;
  esac
  say "Installing pm2-logrotate..."
  if $PM2 install pm2-logrotate >/dev/null 2>&1; then
    $PM2 set pm2-logrotate:max_size 50M >/dev/null 2>&1 || true
    $PM2 set pm2-logrotate:retain 7 >/dev/null 2>&1 || true
    $PM2 set pm2-logrotate:compress true >/dev/null 2>&1 || true
  else
    say "WARNING: could not install pm2-logrotate; install it by hand (docs/scaling.md)."
  fi
}

# -------------------------------------------------------------- switch ------

# From here on a cancelled run must not stop halfway: one app down and the
# other not yet started is an outage. Failures are handled explicitly instead.
critical() {
  say "Switching. From here the deploy finishes even if this run is cancelled."
  trap '' HUP INT TERM PIPE
  set +e
  # A cancelled run closes the ssh pipe. tee -p goes on writing the log file
  # and ignores the dead pipe, so pm2 and node never hit EPIPE mid-switch.
  exec > >(tee -p "$PERSIST/last-switch.log") 2>&1
}

# standby_check TARGET: start TARGET beside the live release on the standby
# ports and wait for it to pass. Its PM2 names are left in temp_names.
standby_check() {
  local target="$1" sb_next=$((APP_PORT + STANDBY_OFFSET)) sb_back=$((BACKEND_PORT + STANDBY_OFFSET))
  temp_names="$(apps_of "$target" standby | cut -d' ' -f1)"
  pm2_delete $temp_names   # left behind by a run that was killed
  port_free "$sb_next" && port_free "$sb_back" ||
    die "standby port $sb_next or $sb_back is held by something outside PM2."
  say "Health-checking the new release on standby ports $sb_next and $sb_back..."
  local t0=$SECONDS
  pm2_start "$target" standby
  if ! wait_healthy "$sb_back" "$sb_next"; then
    say "The new release failed its health check. The old release is still serving."
    show_logs $temp_names
    return 1
  fi
  standby_secs=$((SECONDS - t0))
  say "Passed on the standby ports after ${standby_secs}s."
}

# restart_from DIR: replace each live app (DEPLOY_SLOTS=1) by DIR's, one at a
# time, and print how long its port did not answer. WAIT is the seconds each
# app may take to answer (default HEALTH_TIMEOUT).
restart_from() {
  local dir="$1" wait="${2:-$HEALTH_TIMEOUT}" name port kind t0
  while read -r name port <&3; do
    case "$name" in ibgram-backend*) kind=backend ;; *) kind=next ;; esac
    t0="$EPOCHREALTIME"
    pm2_delete "$name"
    free_port "$port"
    if ! pm2_start "$dir" main "$name" >/dev/null || ! wait_up "$kind" "$port" "$wait"; then
      say "$name did not come back on port $port."
      show_logs "$name"
      return 1
    fi
    say "$name answered on port $port again after $(awk -v a="$t0" -v b="$EPOCHREALTIME" 'BEGIN { printf "%.1f", b - a }')s."
  done 3<<<"$(apps_of "$dir" main)"
}

# DEPLOY_SLOTS=1: check TARGET on standby ports, then restart the live apps from
# it on their own ports. The gap per app is its stop plus the new boot.
switch_main() {
  local target="$1" active="$2"
  standby_check "$target" || return 1

  critical
  set_ports "$target" main
  # The same code just passed the standby check, so it usually answers in about
  # 5 s and 30 s is plenty: longer only extends the outage before the rollback
  # below. A busy box slows both boots alike (11 Dec: 41 s on standby, then no
  # answer in 30 s here, and 43 s for the old release to come back), so allow
  # twice the standby time, within HEALTH_TIMEOUT.
  local boot_wait=$((standby_secs * 2))
  [ "$boot_wait" -ge 30 ] || boot_wait=30
  [ "$boot_wait" -le "$HEALTH_TIMEOUT" ] || boot_wait=$HEALTH_TIMEOUT
  if restart_from "$target" "$boot_wait"; then
    pm2_delete $temp_names
    temp_names=""
    drop_others $(apps_of "$target" main | cut -d' ' -f1)
    point_current "$target"
    say "Checking the live ports again..."
    wait_healthy "$BACK_PORT" "${NEXT_PORTS[@]}" && return 0
  fi

  say "The new release failed after the switch. Starting the old one again..."
  pm2_delete $temp_names
  temp_names=""
  if [ -n "$active" ] && restart_from "$active"; then
    set_ports "$active" main
    if wait_healthy "$BACK_PORT" "${NEXT_PORTS[@]}"; then
      point_current "$active"
      $PM2 save >/dev/null
      say "Rolled back: the old release is serving."
      return 1
    fi
  fi
  say "ROLLBACK FAILED: check 'pm2 list' and 'pm2 logs' on the VPS now."
  failed_release=""   # whatever is running stays
  return 1
}

# DEPLOY_SLOTS=2: start TARGET on the idle slot, then stop the live one. nginx
# (an upstream over both ports, docs/scaling.md) retries on the other slot, so
# there is no gap. Slot b is live when only its apps (the "-2" names) run.
switch_slot() {
  local target="$1" active="$2" live=a idle=b ours
  # nginx sends traffic to a slot as soon as it listens, so a release that
  # cannot pass on the private standby ports never reaches a slot.
  standby_check "$target" || return 1
  pm2_delete $temp_names

  ours=" $(pm2_query ours | paste -sd' ' -) "
  case "$ours" in
    *" ibgram-nextjs "*) ;;
    *" ibgram-nextjs-2 "*) live=b idle=a ;;
  esac
  set_ports "$target" "$idle"
  temp_names="$(apps_of "$target" "$idle" | cut -d' ' -f1)"
  pm2_delete $temp_names   # a leftover, or NEXT_INSTANCES=2's second instance
  port_free "${NEXT_PORTS[0]}" && port_free "$BACK_PORT" ||
    die "slot $idle's port ${NEXT_PORTS[0]} or $BACK_PORT is held by something outside PM2."
  say "Starting the new release on idle slot $idle (ports ${NEXT_PORTS[0]} and $BACK_PORT)..."
  pm2_start "$target" "$idle"
  if ! wait_healthy "$BACK_PORT" "${NEXT_PORTS[@]}"; then
    say "The new release failed its health check. Slot $live is still serving."
    show_logs $temp_names
    return 1
  fi
  # nginx tries a port it marked failed again only after fail_timeout (5 s in
  # the vhost text): let it find the new slot before the old one stops.
  sleep 6

  critical
  local new_names="$temp_names"
  drop_others $new_names
  point_current "$target"
  say "Stopped slot $live. Checking slot $idle again, and the site through nginx..."
  if wait_healthy "$BACK_PORT" "${NEXT_PORTS[@]}" && public_ok; then
    temp_names=""
    return 0
  fi

  say "The new release failed after the switch. Starting the old one on slot $live again..."
  if [ -n "$active" ] && pm2_start "$active" "$live" >/dev/null && set_ports "$active" "$live" &&
    wait_healthy "$BACK_PORT" "${NEXT_PORTS[@]}"; then
    pm2_delete $new_names
    temp_names=""
    point_current "$active"
    $PM2 save >/dev/null
    say "Rolled back: the old release is serving on slot $live."
    return 1
  fi
  say "ROLLBACK FAILED: check 'pm2 list' and 'pm2 logs' on the VPS now."
  temp_names=""
  failed_release=""
  return 1
}

# activate TARGET ACTIVE: make release TARGET live in place of ACTIVE.
activate() {
  local target="$1" active="$2"
  merge_static "$active" "$target"
  # Called plainly, not with `|| return`, which would switch off set -e inside:
  # a failure before critical() then exits at once, one after it returns 1.
  if [ "$SLOTS" = 2 ]; then
    switch_slot "$target" "$active"
  else
    switch_main "$target" "$active"
  fi
  [ "$?" -eq 0 ] || return 1

  failed_release=""
  if [ -n "$active" ] && [ "$active" != "$D" ]; then
    basename "$active" >"$PERSIST/previous"
  else
    rm -f "$PERSIST/previous"
  fi
  publish_root_files "$target"
  remove_legacy
  prune_releases "$target" "$(previous_dir)"
  $PM2 save
  setup_logrotate
  say "Deployment complete: $(basename "$target") is live."
}

# --------------------------------------------------------------- phases -----

# One deploy at a time on this box, whatever started it (two runs, a rollback,
# a run by hand). fd 9 stays open, and so holds the lock, until the script ends.
lock() {
  exec 9>"$PERSIST/deploy.lock"
  say "Waiting for the deploy lock (up to 15 min)..."
  flock -w 900 9 || die "another deploy has held $PERSIST/deploy.lock for 15 minutes."
}

# The standby check runs a second Next.js beside the live one, so die here,
# before anything is touched, when the box cannot hold both.
check_memory() {
  local cap="${NEXT_MAX_MEMORY:-2560M}" need_mb avail_mb live_mb
  case "$cap" in
    *[Gg]) need_mb=$((${cap%[Gg]} * 1024)) ;;
    *[Mm]) need_mb="${cap%[Mm]}" ;;
    *) need_mb="$cap" ;;
  esac
  case "$need_mb" in '' | *[!0-9]*) return 0 ;; esac   # unparseable: do not guess
  # NEXT_MAX_MEMORY is the restart cap, not what a Next.js process uses. Size the
  # standby from the live one instead (largest ibgram-nextjs RSS, plus 512 MB for
  # the standby backend), never above the cap; the cap is only the fallback when
  # nothing is running yet.
  live_mb="$({ $PM2 jlist 2>/dev/null || true; } | node -e '
    let raw = "";
    process.stdin.on("data", (d) => (raw += d)).on("end", () => {
      let list = [], max = 0;
      try { list = JSON.parse(raw.slice(raw.indexOf("["))); } catch {}
      for (const p of list) {
        if (/^ibgram-nextjs(-[0-9]+)?$/.test(p.name) && p.monit) max = Math.max(max, p.monit.memory || 0);
      }
      if (max > 0) console.log(Math.ceil(max / 1048576));
    });' 2>/dev/null || true)"
  case "$live_mb" in '' | *[!0-9]*) ;; *) [ $((live_mb + 512)) -ge "$need_mb" ] || need_mb=$((live_mb + 512)) ;; esac
  need_mb=$((need_mb + 1024))
  avail_mb="$(awk '/^MemAvailable:/ { printf "%d", $2 / 1024 }' /proc/meminfo 2>/dev/null || true)"
  [ -n "$avail_mb" ] || return 0
  say "Memory: the standby check needs $need_mb MB (live Next.js ${live_mb:-unknown} MB + standby backend + 1 GB, capped by NEXT_MAX_MEMORY); $avail_mb MB available."
  [ "$avail_mb" -ge "$need_mb" ] || die "only $avail_mb MB of memory is available, $need_mb MB needed to health-check beside the live release. The running app was not touched."
}

preflight() {
  local active prev need nm free
  mkdir -p "$RELEASES" "$PERSIST/incoming"
  lock
  rm -f "$PERSIST"/incoming/*   # uploads of runs that never finished
  active="$(active_dir)"
  prev="$(previous_dir)"
  prune_releases "$active" "$prev"

  nm=$((2 * GIB))
  if [ -n "$active" ] && [ -d "$active/node_modules" ]; then
    nm=$(($(du -sk "$active/node_modules" | cut -f1) * 1024))
  fi
  need=$((${ARTIFACT_BYTES:?} + ${EXTRACT_BYTES:?} + nm + 2 * GIB))
  free="$(df -Pk "$D" | awk 'NR == 2 { printf "%.0f", $4 * 1024 }')"
  if [ "$free" -lt "$need" ] && [ -n "$prev" ]; then
    say "Short of disk space: removing the previous release too."
    prune_releases "$active"
    free="$(df -Pk "$D" | awk 'NR == 2 { printf "%.0f", $4 * 1024 }')"
  fi
  check_memory
  say "Disk: this deploy needs $((need / 1048576)) MB (upload, unpacked build, node_modules, 2 GB margin); $((free / 1048576)) MB free."
  [ "$free" -ge "$need" ] || die "not enough disk space in $D. The running app was not touched."
}

deploy() {
  local id="${RELEASE_ID:?}" active release tarball
  mkdir -p "$PERSIST"
  lock
  release="$RELEASES/$id"
  tarball="$PERSIST/incoming/$id.tgz"
  active="$(active_dir)"
  [ -s "$tarball" ] || die "no uploaded build at $tarball"
  [ ! -e "$release" ] || die "release $id already exists"

  failed_release="$release"
  mkdir -p "$release"
  say "Unpacking release $id..."
  low tar -xzf "$tarball" -C "$release"
  rm -f "$tarball"
  [ -f "$release/.next/BUILD_ID" ] || die "the build has no .next/BUILD_ID"
  (cd "$release/.next/static" && find . -type f) >"$release/.next/static-own.txt"
  link_data "$release"
  install_modules "$active" "$release"

  say "Generating the Prisma client..."
  (cd "$release" && npx --no-install prisma generate --schema database/prisma/schema.prisma)
  sync_schema "$release"
  # The new code reads ConsentRecord.grantedByUserId, which db push has just
  # added empty: until phase16 copies the grantor across from the audit log,
  # every staff-recorded parent consent stops counting. So it runs here,
  # before activate. Ledgered, so later deploys find it applied and skip it.
  say "Backfilling consent grantors (phase16)..."
  (cd "$release" && node scripts/migrate-all.mjs --write --only phase16/)
  # The access hierarchy: seeds the ten roles, gives everyone below L0 the role
  # matching their level, and locks access audit rows. Before it runs the new
  # code still works (no role = the level's standard role), so this is about
  # being right on day one, not about crashing. Old code ignores everything it
  # adds. Ledgered like phase16.
  say "Seeding access roles (phase17)..."
  (cd "$release" && node scripts/migrate-all.mjs --write --only phase17/)
  # Job applications made before Phase 9 wired them into the leads console:
  # one idempotent INSERT (ON CONFLICT DO NOTHING) that gives each its demand
  # row at the stage its own status implies, with no owner and no SLA clock.
  # Ledgered, so later deploys skip it.
  say "Backfilling job-application leads (phase9/003)..."
  (cd "$release" && node scripts/migrate-all.mjs --write --only phase9/003)
  # Google Analytics was taken out of the console: wipe a stored GA4 key, if any.
  # In phase10/ because phase10/001 creates the Integration table it updates.
  say "Wiping the GA4 integration key (phase10/002)..."
  (cd "$release" && node scripts/migrate-all.mjs --write --only phase10/002)
  say "Seeding the database..."
  (cd "$release" && npm run db:seed && npm run db:seed-cms)

  activate "$release" "$active"
}

rollback() {
  local active prev
  mkdir -p "$PERSIST"
  lock
  active="$(active_dir)"
  prev="$(previous_dir)"
  [ -n "$prev" ] || die "there is no previous release to roll back to."
  say "Rolling back from $(basename "$active") to $(basename "$prev")..."
  activate "$prev" "$active"
}

# After a deploy: rebuild the crawl /admin/seo/health reads (var/seo-graph.json,
# which every release links to $D/var) against the release now live. Detached,
# so the deploy does not wait on ~9,500 requests; the nightly crontab line that
# seo_graph_cron installs keeps it fresh between deploys. Concurrency 4, not the
# default 8: the app processes have just restarted.
seo_graph() {
  local active log="$D/var/seo-graph.log"
  active="$(active_dir)"
  [ -n "$active" ] || die "no live release to crawl."
  mkdir -p "$D/var"
  (cd "$active" && nohup node scripts/seo/build-seo-graph.mjs --concurrency 4 \
    --out "${SEO_GRAPH_PATH:-var/seo-graph.json}" >"$log" 2>&1 </dev/null &)
  say "SEO graph crawl started in the background; it logs to $log."
  seo_graph_cron "$log"
}

# The nightly refresh between deploys (afterdeploytask.md §18f), installed by
# the deploy so nobody has to. The trailing marker makes a rerun replace the
# line, never add a second. Any crontab -l failure other than "no crontab"
# leaves the crontab alone: piping a half-read crontab back would wipe the
# automation tick that lives in the same file.
seo_graph_cron() {
  local log="$1" dir="$D/current" node_bin existing rest line status=0
  [ -L "$dir" ] || dir="$D" # the pre-release layout serves from DEPLOY_PATH itself
  command -v crontab >/dev/null 2>&1 || { say "No crontab here; add the §18f line by hand."; return 0; }
  node_bin="$(command -v node)" || return 0
  if ! existing="$(crontab -l 2>/dev/null)"; then
    case "$(crontab -l 2>&1)" in
      *"no crontab"*) existing="" ;;
      *) say "Could not read the crontab; the nightly SEO crawl is not scheduled."; return 0 ;;
    esac
  fi
  line="30 2 * * * cd $dir && $node_bin scripts/seo/build-seo-graph.mjs --out ${SEO_GRAPH_PATH:-var/seo-graph.json} >> $log 2>&1 # ibgram-seo-graph"
  grep -qxF -- "$line" <<<"$existing" && return 0
  # Drop the old marked line and any §18f line added by hand, so one crawl runs.
  # grep -v exits 1 when it keeps nothing; anything above 1 is a real failure.
  rest="$(grep -vE -- '# ibgram-seo-graph$|scripts/seo/build-seo-graph\.mjs' <<<"$existing")" || status=$?
  [ "$status" -le 1 ] || { say "Could not filter the crontab; the nightly SEO crawl is not scheduled."; return 0; }
  if printf '%s\n' ${rest:+"$rest"} "$line" | crontab -; then
    say "Nightly SEO crawl scheduled at 02:30 server time."
  else
    say "Could not write the crontab; the nightly SEO crawl is not scheduled."
  fi
}

on_exit() {
  local status=$?
  trap '' HUP INT TERM PIPE
  set +e
  if [ "$status" -ne 0 ]; then
    [ -z "$temp_names" ] || pm2_delete $temp_names
    rm -f "$PERSIST"/incoming/*
    if [ -n "$failed_release" ] && [ -d "$failed_release" ]; then
      if grep -qF "$failed_release/" <<<"$(pm2_query paths)"; then
        say "Kept $failed_release: PM2 still runs from it."
      else
        say "Removing the unfinished release $(basename "$failed_release"). The old release is serving."
        rm -rf "$failed_release"
      fi
    fi
  fi
  [ -z "$probe_body" ] || rm -f "$probe_body"
  exit "$status"
}

main() {
  # Before the switch, a cancelled run (ssh gone: the next write fails) gives up
  # cleanly; the old release is still serving. critical() replaces these.
  trap 'exit 1' HUP INT TERM PIPE
  load_node_path
  init
  trap on_exit EXIT
  check_settings
  case "${1:-}" in
    preflight) preflight ;;
    deploy) deploy ;;
    rollback) rollback ;;
    seo-graph) seo_graph ;;
    *) die "usage: remote-deploy.sh preflight|deploy|rollback|seo-graph" ;;
  esac
}

main "$@"
