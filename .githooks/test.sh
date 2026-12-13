#!/bin/sh
# Tests for the git hooks in this folder.
#
#   sh .githooks/test.sh              every section
#   sh .githooks/test.sh pre-commit   only the named sections: commit-msg,
#                                     pre-commit, history, wired, pre-push (or
#                                     one part of them: history-commit,
#                                     history-push, pre-push-main,
#                                     pre-push-baseline, pre-push-outgoing,
#                                     pre-push-messages, pre-push-release),
#                                     modes, real-gitleaks
#
# Each case runs in a throwaway repository under a temporary directory, with the
# user's and the system's git config and the user's GnuPG keys shut out, and a
# throwaway bare repository as its remote, filled with fetch. pre-push is called
# directly, or through `git hook run`, with the input git would give it; only one
# `wired` case runs a real git push, to its own throwaway remote. gitleaks is
# replaced by a stand-in, so every case runs where it isn't installed, except in
# `real-gitleaks`, which runs the installed one and skips where there is none. A
# setup step that fails stops the run, so no case checks the wrong state. Only
# `modes` looks at this checkout, and only reads its index and the line endings of
# the hook files.

set -u

sections=$*
# want <section>: true when that section was asked for, or when none were.
want() {
  [ -z "$sections" ] && return 0
  for s in $sections; do
    case $1 in
      "$s" | "$s"-*) return 0 ;;
    esac
  done
  return 1
}

hooks=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd) || exit 1
work=$(mktemp -d) || exit 1
# GnuPG may start daemons in the throwaway home; stop them before it is removed.
trap '[ -d "$work/gnupg" ] && gpgconf --homedir "$work/gnupg" --kill all >/dev/null 2>&1; cd / && rm -rf "$work"' EXIT
trap 'exit 130' HUP INT TERM

unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY \
  GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_COMMON_DIR GIT_PREFIX GIT_CONFIG \
  GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT GIT_TEMPLATE_DIR GIT_REPLACE_REF_BASE \
  GIT_GRAFT_FILE GIT_NO_REPLACE_OBJECTS GIT_CEILING_DIRECTORIES GIT_TRACE \
  GIT_TRACE_PACKET GIT_TRACE_PERFORMANCE GIT_TRACE_SETUP GIT_AUTHOR_NAME \
  GIT_AUTHOR_EMAIL GIT_AUTHOR_DATE GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL \
  GIT_COMMITTER_DATE GIT_SSH GIT_SSH_COMMAND GIT_SSH_VARIANT GIT_NAMESPACE \
  GIT_DEFAULT_HASH
# gitleaks would read these, so the stand-in checks that no case runs with them.
unset GITLEAKS_CONFIG GITLEAKS_CONFIG_TOML XDG_CONFIG_HOME
# Every remote here is a local path, so no case can reach the network, even with a
# hook broken on purpose. GIT_TERMINAL_PROMPT=0 stops git asking for a password.
export GIT_ALLOW_PROTOCOL=file GIT_TERMINAL_PROMPT=0
export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL="$work/gitconfig"
export HOME="$work/home"
export GNUPGHOME="$work/gnupg"
mkdir -p "$HOME" "$GNUPGHOME" "$work/bin" "$work/badtr" "$work/noawk" "$work/toolshim" &&
  chmod 700 "$GNUPGHOME" || exit 1
cat >"$GIT_CONFIG_GLOBAL" <<'EOF'
[user]
	name = Test User
	email = test@example.com
[init]
	defaultBranch = main
[commit]
	gpgsign = false
[advice]
	detachedHead = false
	graftFileDeprecated = false
EOF

zero=0000000000000000000000000000000000000000
base_path=$PATH
# What pre-push adds to gitleaks' log options, so merges, diff attributes and color
# can't hide a change from the scan.
diffopts="--diff-merges=first-parent --text --no-textconv --no-ext-diff --no-color"
# winpath <path>: the path as git for Windows writes it (C:/...), which is the form
# git hands a hook. Elsewhere it is the path as it is.
winpath() { cygpath -m "$1" 2>/dev/null || printf '%s\n' "$1"; }
# No case may find a repository above the throwaway folder.
GIT_CEILING_DIRECTORIES=$(winpath "$work")
export GIT_CEILING_DIRECTORIES

# A stand-in for gitleaks: it records its arguments, where it ran and whether
# replace objects were off, and exits with $STUB_EXIT. With STUB_SCAN=yes it runs
# the git command the real gitleaks runs instead (git diff -U0 --no-ext-diff --staged .
# for --pre-commit, otherwise git log -p -U0 and the --log-opts split on spaces),
# and reports a leak (exit 1) when a line that git shows as added holds
# $STUB_MARKER. So the scan cases see what git really prints for gitleaks. It says
# which happened, so a git that fails under it can't pass for a leak found.
cat >"$work/bin/gitleaks" <<'EOF'
#!/bin/sh
printf '%s\n' "$@" >>"$STUB_LOG"
# A gitleaks that read its stdin would take the hook's remaining ref lines.
cat >/dev/null
printf 'top=%s\nprefix=%s\nno-replace=%s\nconfig=%s\nconfig-toml=%s\n' \
  "$(git rev-parse --show-toplevel 2>/dev/null || echo none)" \
  "$(git rev-parse --show-prefix 2>/dev/null)" "${GIT_NO_REPLACE_OBJECTS-unset}" \
  "${GITLEAKS_CONFIG-unset}" "${GITLEAKS_CONFIG_TOML-unset}" >>"$STUB_ENV"
# The config git would use for gitleaks' own git command.
for key in color.ui color.diff log.showRoot log.showSignature log.decorate format.pretty \
  diff.noprefix diff.mnemonicPrefix diff.relative diff.srcPrefix diff.dstPrefix core.commitGraph; do
  printf '%s=%s\n' "$key" "$(git config --get "$key")"
done >"$STUB_PINS"
if [ "${STUB_SCAN-}" = yes ]; then
  case " $* " in
    *" --pre-commit "*)
      git -C . diff -U0 --no-ext-diff --staged . >"$STUB_OUT" ||
        { echo "gitleaks stand-in: git failed" >&2; exit 2; }
      ;;
    *)
      opts=
      for a in "$@"; do
        case $a in --log-opts=*) opts=${a#--log-opts=} ;; esac
      done
      set -f
      IFS=' '
      # shellcheck disable=SC2086
      git -C . log -p -U0 $opts >"$STUB_OUT" ||
        { echo "gitleaks stand-in: git failed" >&2; exit 2; }
      ;;
  esac
  if grep -q "^+.*$STUB_MARKER" "$STUB_OUT"; then
    echo "gitleaks stand-in: found the marker" >&2
    exit 1
  fi
  exit 0
fi
exit "${STUB_EXIT:-0}"
EOF
chmod +x "$work/bin/gitleaks"
stub_path="$work/bin:$base_path"
STUB_LOG="$work/gitleaks.log"
STUB_ENV="$work/gitleaks.env"
STUB_OUT="$work/gitleaks.out"
STUB_PINS="$work/gitleaks.pins"
STUB_MARKER=stub-marker-0042
STUB_EXIT=0
export STUB_LOG STUB_ENV STUB_OUT STUB_PINS STUB_MARKER STUB_EXIT

# A PATH without gitleaks, for the "not installed" cases.
nogl_path=$base_path
hide_ok=yes
real=$(command -v gitleaks 2>/dev/null) || real=
if [ -n "$real" ]; then
  nogl_path=$(printf '%s\n' "$base_path" | tr ':' '\n' |
    grep -vxF -- "$(dirname -- "$real")" | paste -s -d : -)
  if env PATH="$nogl_path" sh -c 'command -v gitleaks' >/dev/null 2>&1 ||
    ! env PATH="$nogl_path" sh -c 'command -v git' >/dev/null 2>&1; then
    hide_ok=no
  fi
fi
if [ "$hide_ok" = no ]; then
  echo "test.sh: gitleaks ($real) shares a folder with git, so it can't be hidden for the" \
    "cases that run without it, and they would run the real scanner. Install it in its own folder." >&2
  exit 1
fi

# A tr that fails one chosen call ($BADTR) and runs the real tr otherwise: the step
# that turns the NUL-separated path list into lines ("convert"), or the one that
# looks for control characters in it ("control").
real_tr=$(command -v tr) || exit 1
cat >"$work/badtr/tr" <<EOF
#!/bin/sh
case "\$1:\${BADTR-}" in
  '\\000:convert' | '-cd:control') exit 3 ;;
esac
exec "$real_tr" "\$@"
EOF
chmod +x "$work/badtr/tr"
badtr_path="$work/badtr:$nogl_path"

# grep, cut, sort, tr and sed that fail one chosen call ($SHIM_FAIL), and run the
# real tool otherwise. grep fails only where a hook filters the signatures, the
# modes or the addresses, since commit-msg runs grep too; tr only where pre-push
# reads a baseline; sed there, and where it cuts a message from its header or reads
# the author and committer lines.
for tool in grep cut sort tr sed paste; do
  real_tool=$(command -v "$tool") || exit 1
  case $tool in
    grep) when='case "$*" in *"-v ^G "*) [ "${SHIM_FAIL-}" = grep-signatures ] && exit 2 ;; *"-v ^100755 "*) [ "${SHIM_FAIL-}" = grep-modes ] && exit 2 ;; *"anthropic\\.com("*) [ "${SHIM_FAIL-}" = grep-emails ] && exit 2 ;; esac' ;;
    tr) when='case "$1" in -d) [ "${SHIM_FAIL-}" = tr-flat ] && exit 3 ;; esac; case "$*" in "A-F a-f") [ "${SHIM_FAIL-}" = tr-baseline ] && exit 3 ;; esac' ;;
    sed) when='case "$1" in "s/#.*//") [ "${SHIM_FAIL-}" = sed-baseline ] && exit 3 ;; "1,/^$/d") [ "${SHIM_FAIL-}" = sed-header ] && exit 3 ;; esac; case "${2-}" in "1,/^$/{"*) [ "${SHIM_FAIL-}" = sed-idents ] && exit 3 ;; esac' ;;
    *) when="[ \"\${SHIM_FAIL-}\" = $tool ] && exit 3" ;;
  esac
  printf '#!/bin/sh\n%s\nexec "%s" "$@"\n' "$when" "$real_tool" >"$work/toolshim/$tool" &&
    chmod +x "$work/toolshim/$tool" || exit 1
done
tool_path="$work/toolshim:$nogl_path"

# A git that fails one chosen call ($SHIM_FAIL) and runs the real git otherwise.
# With $SHIM_RECORD set, it appends to that file, for each call that walks commits,
# the core.commitGraph and test.kept settings that call runs with.
real_git=$(command -v git) || exit 1
mkdir -p "$work/gitshim" || exit 1
cat >"$work/gitshim/git" <<EOF
#!/bin/sh
if [ -n "\${SHIM_RECORD-}" ]; then
  case " \$* " in
    *" rev-list "*) what=rev-list ;;
    *" diff-tree "*) what=diff-tree ;;
    *" merge-base "*) what=merge-base ;;
    *" log --first-parent "*) what=log-first-parent ;;
    *) what= ;;
  esac
  if [ -n "\$what" ]; then
    printf '%s commitGraph=%s kept=%s\n' "\$what" "\$("$real_git" config --get core.commitGraph)" \
      "\$("$real_git" config --get test.kept)" >>"\$SHIM_RECORD"
  fi
fi
case "\$*" in
  *log\ -1\ --format=%ae*) [ "\${SHIM_FAIL-}" = log-emails ] && exit 3 ;;
  *ls-files\ -s\ *) [ "\${SHIM_FAIL-}" = ls-files ] && exit 3 ;;
  *for-each-ref*refs/replace/*) [ "\${SHIM_FAIL-}" = for-each-ref ] && exit 3 ;;
  *--git-path\ info/grafts*) [ "\${SHIM_FAIL-}" = git-path ] && exit 3 ;;
  *diff\ --cached\ --name-only*) [ "\${SHIM_FAIL-}" = diff-cached ] && exit 3 ;;
  *diff-tree\ -r\ -m*) [ "\${SHIM_FAIL-}" = diff-tree ] && exit 3 ;;
  *log\ -1\ --format=%B*) [ "\${SHIM_FAIL-}" = log-message ] && exit 3 ;;
  *log\ --first-parent\ --format=%G*) [ "\${SHIM_FAIL-}" = log-signatures ] && exit 3 ;;
  *rev-parse\ --is-shallow-repository*) [ "\${SHIM_FAIL-}" = is-shallow ] && exit 3 ;;
  *ls-tree*signed-baseline*) [ "\${SHIM_FAIL-}" = ls-tree ] && exit 3 ;;
  *ls-remote\ --get-url*) [ "\${SHIM_FAIL-}" = get-url ] && exit 3 ;;
  *ls-remote\ --upload-pack*) [ "\${SHIM_FAIL-}" = ls-remote ] && exit 3 ;;
  *cat-file\ -t\ *) [ "\${SHIM_FAIL-}" = cat-file-type ] && exit 3 ;;
  *cat-file\ commit\ *) [ "\${SHIM_FAIL-}" = cat-file-commit ] && exit 3 ;;
  *cat-file\ tag\ *)
    [ "\${SHIM_FAIL-}" = cat-file-tag ] && exit 3
    # a tag whose object line isn't a hash
    if [ "\${SHIM_FAIL-}" = tag-object ]; then
      "$real_git" "\$@" | sed '1s/^object .*/object not-a-hash/'
      exit 0
    fi
    ;;
esac
exec "$real_git" "\$@"
EOF
chmod +x "$work/gitshim/git"
shim_path="$work/gitshim:$nogl_path"

# An ssh-keygen that vouches for every signature, set by a repository's own config.
cat >"$work/fake-ssh-keygen" <<'EOF'
#!/bin/sh
case "$*" in
  *find-principals*) echo "test@example.com" ;;
  *verify*) cat >/dev/null; echo 'Good "git" signature for test@example.com with ED25519 key SHA256:fake' ;;
esac
exit 0
EOF
chmod +x "$work/fake-ssh-keygen"
fake_keygen=$(cygpath -m "$work/fake-ssh-keygen" 2>/dev/null) || fake_keygen="$work/fake-ssh-keygen"

# A gpg (or gpgsm) that signs anything and vouches for every signature, for a
# repository's own gpg.program or gpg.x509.program. $FAKE_ARMOR picks the armor.
cat >"$work/fake-gpg" <<'EOF'
#!/bin/sh
cat >/dev/null
case "$*" in
  *--verify*)
    echo '[GNUPG:] NEWSIG'
    echo '[GNUPG:] GOODSIG 0123456789ABCDEF Test User <test@example.com>'
    echo '[GNUPG:] VALIDSIG 0123456789ABCDEF0123456789ABCDEF01234567 2026-11-23 1700000000 0 4 0 22 8 00 0123456789ABCDEF0123456789ABCDEF01234567'
    echo '[GNUPG:] TRUST_ULTIMATE 0 pgp'
    ;;
  *)
    printf '%s\n' "-----BEGIN ${FAKE_ARMOR:-PGP SIGNATURE}-----" fake "-----END ${FAKE_ARMOR:-PGP SIGNATURE}-----"
    printf '\n[GNUPG:] SIG_CREATED D 22 8 00 1700000000 0123456789ABCDEF\n' >&2
    ;;
esac
exit 0
EOF
chmod +x "$work/fake-gpg"
fake_gpg=$(cygpath -m "$work/fake-gpg" 2>/dev/null) || fake_gpg="$work/fake-gpg"

# The hooks without never-commit.awk, for the error branches.
cp "$hooks/pre-commit" "$hooks/pre-push" "$hooks/real-history.sh" "$hooks/commit-msg" \
  "$work/noawk/" || exit 1

# Throwaway SSH keys: one allowed signer, and one stranger.
ssh-keygen -q -t ed25519 -N '' -C signer -f "$work/key" </dev/null || exit 1
ssh-keygen -q -t ed25519 -N '' -C stranger -f "$work/otherkey" </dev/null || exit 1
printf 'test@example.com %s\n' "$(cut -d ' ' -f 1,2 "$work/key.pub")" >"$work/allowed_signers"
# pre-push takes the allowed signers from the global config only.
git config --global gpg.ssh.allowedSignersFile "$(winpath "$work/allowed_signers")" || exit 1

passed=0
failed=0
skipped=0
ok() {
  passed=$((passed + 1))
  printf 'ok    %s\n' "$1"
}
not_ok() {
  failed=$((failed + 1))
  printf 'FAIL  %s\n' "$1"
  if [ -s "$work/out" ]; then sed 's/^/      | /' "$work/out"; fi
}
# skip <name>: a case that can't run here. Where CI is set it fails instead, since
# CI is where every case must run.
skip() {
  if [ -n "${CI-}" ]; then
    : >"$work/out"
    not_ok "$1 (skipped, and CI is set: every case must run there)"
    return
  fi
  skipped=$((skipped + 1))
  printf 'skip  %s\n' "$1"
}

# run <command...>: runs it, keeps its output in $work/out and its status in $rc.
run() {
  "$@" >"$work/out" 2>&1
  rc=$?
}
# refused: the hooks refuse with exit 1. Any other failure (a crash, a syntax
# error) is a broken hook, not a refusal.
refused() {
  name=$1
  shift
  run "$@"
  if [ "$rc" -eq 1 ]; then ok "$name"; else not_ok "$name (expected a refusal, exit 1; got $rc)"; fi
}
accepted() {
  name=$1
  shift
  run "$@"
  if [ "$rc" -eq 0 ]; then ok "$name"; else not_ok "$name (expected exit 0, got $rc)"; fi
}
# must <command...>: a setup step. If it fails, the run stops.
must() {
  "$@" || { echo "setup failed: $*" >&2; exit 1; }
}
# said <name> <text>: the last command run printed this text.
said() {
  if grep -qF -- "$2" "$work/out"; then ok "$1"; else not_ok "$1 (the output lacks: $2)"; fi
}
# lacks <name> <text>: the last command run did not print this text.
lacks() {
  if grep -qF -- "$2" "$work/out"; then not_ok "$1 (the output has: $2)"; else ok "$1"; fi
}
# exactly <name> <file> <line...>: the file holds exactly these lines.
exactly() {
  name=$1
  file=$2
  shift 2
  printf '%s\n' "$@" >"$work/expected"
  if cmp -s "$work/expected" "$file"; then
    ok "$name"
  else
    not_ok "$name (got: $(tr '\n' ' ' <"$file"))"
  fi
}
# scan_refused <name> <command...>: refused because the scan stand-in found the
# marker, not because git failed under it.
scan_refused() {
  name=$1
  shift
  run "$@"
  if [ "$rc" -eq 1 ] && grep -qF "gitleaks stand-in: found the marker" "$work/out"; then
    ok "$name"
  else
    not_ok "$name (expected a refusal, exit 1, for the marker the stand-in found; got $rc)"
  fi
}
# scan_accepted <name> <command...>: let through, and the scan stand-in really ran
# its git command and saw the change: what git printed for it holds an added line
# with $clean_text. So a scan that saw nothing can't pass for a clean one.
clean_text=clean-line-0042
scan_accepted() {
  name=$1
  shift
  : >"$STUB_OUT"
  run "$@"
  if [ "$rc" -ne 0 ]; then
    not_ok "$name (expected exit 0, got $rc)"
  elif ! grep -q "^+.*$clean_text" "$STUB_OUT"; then
    not_ok "$name (the scan stand-in did not see the change)"
  else
    ok "$name"
  fi
}
# utf8_locale: true when C.UTF-8 is a real locale here. A missing one falls back to
# C without a word, and a case run in it would show nothing.
utf8_locale() {
  [ "$(printf '\303\251' | LC_ALL=C.UTF-8 wc -m | tr -d ' ')" = 1 ]
}

n=0
# new_repo: creates an empty repository, and an empty bare one as its remote
# ($remote), and moves into the first.
new_repo() {
  n=$((n + 1))
  remote=$(winpath "$work/remote$n.git")
  git init -q --bare "$remote" && git init -q "$work/repo$n" && cd "$work/repo$n" || exit 1
}
# remote_has <commit> [branch]: the remote gets that commit as refs/heads/<branch>
# (develop by default). It is copied with a fetch into the bare repository.
remote_has() {
  sha=$(git rev-parse --verify "$1^{commit}") &&
    git update-ref refs/test/for-remote "$sha" &&
    git -C "$remote" fetch -q "$(pwd)" "+refs/test/for-remote:refs/heads/${2:-develop}" &&
    git update-ref -d refs/test/for-remote ||
    { echo "setup failed: remote_has $1" >&2; exit 1; }
}
# stage <path>: creates the file, with its folders, and force-adds it.
stage() {
  mkdir -p "$(dirname -- "$1")" && printf 'x\n' >"$1" && git add -f -- "$1" ||
    { echo "setup failed: stage $1" >&2; exit 1; }
}
# stage_name <path>: stages a one-line file under exactly that name, with no file on
# disk. core.protectNTFS=false lets git for Windows take names with control
# characters, which no Windows folder can hold.
stage_name() {
  blob=$(printf 'x\n' | git hash-object -w --stdin) &&
    git -c core.protectNTFS=false update-index --add --cacheinfo "100644,$blob,$1" ||
    { echo "setup failed: stage_name" >&2; exit 1; }
}
# graph_set_parent <commit> <parent>: rewrites the repository's commit-graph file so
# that it names <parent> as <commit>'s first parent, as a file written to lie would.
# Both commits must be in it. The file is a header, a table of chunks (a 4-byte name
# and an 8-byte offset each), OIDF (how many hashes start with each byte), OIDL (the
# commits' hashes, sorted) and CDAT (for each of them, in that order: the tree's
# hash, then the positions in OIDL of the first two parents, 4 bytes each).
graph_set_parent() {
  g_file=.git/objects/info/commit-graph
  od -A n -t x1 -v "$g_file" | tr -s ' \n' '\n\n' | grep -v '^$' >"$work/graph-bytes" ||
    { echo "setup failed: read the commit-graph" >&2; exit 1; }
  g_hash=$((${#1} / 2))
  g_oidf= g_oidl= g_cdat=
  g_chunks=$((0x$(graph_hex 6 1)))
  g_i=0
  while [ "$g_i" -lt "$g_chunks" ]; do
    g_at=$((0x$(graph_hex $((12 + 12 * g_i)) 8)))
    case $(graph_hex $((8 + 12 * g_i)) 4) in
      4f494446) g_oidf=$g_at ;;
      4f49444c) g_oidl=$g_at ;;
      43444154) g_cdat=$g_at ;;
    esac
    g_i=$((g_i + 1))
  done
  [ -n "$g_oidf" ] && [ -n "$g_oidl" ] && [ -n "$g_cdat" ] ||
    { echo "setup failed: the commit-graph lacks a chunk" >&2; exit 1; }
  g_total=$((0x$(graph_hex $((g_oidf + 255 * 4)) 4)))
  g_child= g_parent=
  g_i=0
  while [ "$g_i" -lt "$g_total" ]; do
    g_oid=$(graph_hex $((g_oidl + g_i * g_hash)) "$g_hash")
    [ "$g_oid" = "$1" ] && g_child=$g_i
    [ "$g_oid" = "$2" ] && g_parent=$g_i
    g_i=$((g_i + 1))
  done
  [ -n "$g_child" ] && [ -n "$g_parent" ] ||
    { echo "setup failed: the commits are not in the commit-graph" >&2; exit 1; }
  g_at=$((g_cdat + g_child * (g_hash + 16) + g_hash))
  # git writes the file read-only.
  chmod u+w "$g_file" &&
    printf "\\000\\000\\$(printf '%03o' $((g_parent / 256)))\\$(printf '%03o' $((g_parent % 256)))" |
    dd of="$g_file" bs=1 seek="$g_at" conv=notrunc 2>/dev/null ||
    { echo "setup failed: write the commit-graph" >&2; exit 1; }
}
# graph_hex <offset> <count>: that many bytes of the commit-graph read last, in hex.
graph_hex() {
  sed -n "$(($1 + 1)),$(($1 + $2))p" "$work/graph-bytes" | tr -d '\n'
}
cr=$(printf '\r')
tab=$(printf '\t')
del=$(printf '\177')
nl_path="photos
test/fixtures/IMG_0001.HEIC"
# fixture_commit <message> [git commit options...]: a setup commit, hooks off.
fixture_commit() {
  m=$1
  shift
  git commit -q --no-verify --allow-empty -m "$m" "$@" </dev/null ||
    { echo "setup failed: commit $m" >&2; exit 1; }
}
# set_baseline <text> [git commit options...]: commits .githooks/signed-baseline
# holding exactly <text>.
set_baseline() {
  mkdir -p .githooks && printf '%s' "$1" >.githooks/signed-baseline &&
    git add .githooks/signed-baseline || { echo "setup failed: set_baseline" >&2; exit 1; }
  shift
  fixture_commit "set the baseline" "$@"
}
# signing_repo: a new repository that signs with the allowed throwaway key.
signing_repo() {
  new_repo
  must git config gpg.format ssh
  must git config user.signingkey "$work/key"
}

cm() { sh "$hooks/commit-msg" "$1"; }
pc() { env PATH="$nogl_path" sh "$hooks/pre-commit"; }
pc_stub() { env PATH="$stub_path" sh "$hooks/pre-commit"; }
pc_scan() { env STUB_SCAN=yes PATH="$stub_path" sh "$hooks/pre-commit"; }
# pp_scan <lines...>: pre-push with the scan stand-in.
pp_scan() {
  printf '%s\n' "$@" | env STUB_SCAN=yes PATH="$stub_path" sh "$hooks/pre-push" origin "$remote"
}
# pp_env_to <NAME=value> <url> <lines...>: pre-push to another URL, one more variable set.
pp_env_to() {
  setting=$1
  url=$2
  shift 2
  printf '%s\n' "$@" | env "$setting" PATH="$nogl_path" sh "$hooks/pre-push" origin "$url"
}
# pp <lines...>: pre-push for a push to the test repo's remote, gitleaks missing.
pp() {
  printf '%s\n' "$@" | env PATH="$nogl_path" sh "$hooks/pre-push" origin "$remote"
}
pp_stub() {
  printf '%s\n' "$@" | env PATH="$stub_path" sh "$hooks/pre-push" origin "$remote"
}
# pp_with <PATH> <hook file> <lines...>: pre-push with another PATH or hook copy.
pp_with() {
  path=$1
  hook=$2
  shift 2
  printf '%s\n' "$@" | env PATH="$path" sh "$hook" origin "$remote"
}
# pp_env <NAME=value> <lines...>: pre-push with one more variable set.
pp_env() {
  setting=$1
  shift
  printf '%s\n' "$@" | env "$setting" PATH="$nogl_path" sh "$hooks/pre-push" origin "$remote"
}
# pp_count <GIT_CONFIG_COUNT> <lines...>: pre-push with that count in the environment,
# one setting for it to count (test.kept=yes), and $INJ naming a file that a count run
# as shell code could create.
pp_count() {
  value=$1
  shift
  printf '%s\n' "$@" | env GIT_CONFIG_COUNT="$value" GIT_CONFIG_KEY_0=test.kept \
    GIT_CONFIG_VALUE_0=yes INJ="$work/injected" PATH="$nogl_path" sh "$hooks/pre-push" origin "$remote"
}
# pp_shim <git call to fail> <lines...>: pre-push with the git shim failing that call.
pp_shim() {
  fail=$1
  shift
  printf '%s\n' "$@" | env SHIM_FAIL="$fail" PATH="$shim_path" sh "$hooks/pre-push" origin "$remote"
}
# pp_tool <tool call to fail> <lines...>: pre-push with the grep/cut/sort shims.
pp_tool() {
  fail=$1
  shift
  printf '%s\n' "$@" | env SHIM_FAIL="$fail" PATH="$tool_path" sh "$hooks/pre-push" origin "$remote"
}
# pp_to <url> <lines...>: pre-push for a push to another URL.
pp_to() {
  url=$1
  shift
  printf '%s\n' "$@" | env PATH="$nogl_path" sh "$hooks/pre-push" origin "$url"
}
# pp_shim_to <git call to fail> <url> <lines...>: pp_shim for a push to another URL.
pp_shim_to() {
  fail=$1
  url=$2
  shift 2
  printf '%s\n' "$@" | env SHIM_FAIL="$fail" PATH="$shim_path" sh "$hooks/pre-push" origin "$url"
}
# pp_badtr <tr call to fail> <lines...>: pre-push with the failing tr.
pp_badtr() {
  mode=$1
  shift
  printf '%s\n' "$@" | env BADTR="$mode" PATH="$badtr_path" sh "$hooks/pre-push" origin "$remote"
}

# Attribution samples. The longer forms are split so that this file never holds
# them whole.
trailer="Co-Authored-By: Claude <noreply@anthropic.com>"
gen1="Generated with"
gen2="[Claude Code](https://claude.com/claude-code)"
session_url="https://claude.ai/code/""session_0123456789"

if want commit-msg; then
echo "commit-msg"
printf '%s\n' "Add the hooks" "" "$trailer" >"$work/m1"
refused "refuses a Co-Authored-By Claude trailer" cm "$work/m1"
printf '%s\n' "Add the hooks" "" "co-authored-by: claude opus <noreply@example.com>" >"$work/m2"
refused "refuses the trailer in lower case" cm "$work/m2"
printf '%s\n' "Add the hooks" "" "Co-authored-by: Helper <helper@anthropic.com>" >"$work/m3"
refused "refuses a co-author at anthropic.com" cm "$work/m3"
printf '%s\n' "Add the hooks" "" "Claude-Session: https://example.invalid/s/1" >"$work/m4"
refused "refuses a Claude-Session trailer" cm "$work/m4"
printf '%s\n' "Add the hooks" "" "$gen1 $gen2" >"$work/m5"
refused "refuses a generated-with line" cm "$work/m5"
printf '%s\n' "Add the hooks" "" "$gen1 claude code" >"$work/m6"
refused "refuses a generated-with line without the link" cm "$work/m6"
printf '%s\n' "Add the hooks" "" "* $gen1 $gen2" >"$work/m11"
refused "refuses a generated-with line with something before it" cm "$work/m11"
printf '%s\n' "Add the hooks" "" "Details: $session_url" >"$work/m7"
refused "refuses a session link anywhere in the message" cm "$work/m7"
printf 'Add the hooks\r\n\r\n%s\r\n' "$trailer" >"$work/m8"
refused "refuses the trailer with CRLF line endings" cm "$work/m8"
printf 'Add the hooks\n\n  %s\n' "$trailer" >"$work/m13"
refused "refuses the trailer indented with spaces" cm "$work/m13"
printf 'Add the hooks\n\n\tClaude-Session: https://example.invalid/s/1\n' >"$work/m14"
refused "refuses a Claude-Session trailer indented with a tab" cm "$work/m14"
printf 'Add the hooks\n\nCo-Authored-By: \351 Claude <noreply@example.com>\n' >"$work/m12"
if utf8_locale; then
  refused "refuses a trailer with a byte that isn't UTF-8 in it, in a UTF-8 locale" \
    env LC_ALL=C.UTF-8 sh "$hooks/commit-msg" "$work/m12"
else
  skip "a trailer with a byte that isn't UTF-8: C.UTF-8 isn't a locale here"
fi
printf '%s\n' "Fix the Claude API timeout in the on-call agent" "" "Retries now back off." >"$work/m9"
accepted "accepts a message that only mentions Claude" cm "$work/m9"
printf '%s\n' "Pair on the deploy CLI" "" "Co-authored-by: Alice Example <alice@example.com>" >"$work/m10"
accepted "accepts a human co-author" cm "$work/m10"
# GitHub skips CI for a head commit whose message holds one of these.
for marker in "[skip ci]" "[ci skip]" "[no ci]" "[skip actions]" "[actions skip]" "[Skip CI]"; do
  printf '%s\n' "Tidy the docs $marker" >"$work/m15"
  refused "refuses $marker, which skips CI" cm "$work/m15"
done
said "... and says why" "asks GitHub to skip CI"
printf '%s\n' "Tidy the docs" "" "" "skip-checks: true" >"$work/m16"
refused "refuses a skip-checks: true trailer" cm "$work/m16"
printf '%s\n' "Tidy the docs" "" "" "skip-checks:true" >"$work/m17"
refused "refuses skip-checks:true without the space" cm "$work/m17"
printf '%s\n' "Explain when CI may skip checks" "" "A skip ci note without brackets is just words." >"$work/m18"
accepted "accepts a message that only talks about skipping CI" cm "$work/m18"
printf '%s\n' "Fix the Claude API timeout [skip ci]" "" "$trailer" >"$work/m19"
refused "refuses a message with both, attribution first" cm "$work/m19"
said "... saying it carries AI attribution" "carries AI attribution"
refused "refuses when the message file is missing" cm "$work/does-not-exist"
refused "refuses when no message file is given" sh "$hooks/commit-msg"
fi

if want pre-commit; then
echo "pre-commit"
for path in "private/notes.md" "Private/notes.md" "PRIVATE/notes.md" "docs/private/notes.md" \
  "private/café.md" "private/my notes.md" "secrets/token.txt" "stacks/edge/secrets/creds.json" \
  ".env" "deploy/.env" "prod.env" ".ENV" ".env.local" ".env.production" "notes.local.md" \
  ".claude/settings.local.json" "private/.env.example" "secrets/.env.example" \
  "deploy/server.key" "certs/site.pem" "id_ed25519" "keys/id_rsa.pub" "home/.ssh/id_ecdsa" \
  "samples/IMG_0001.HEIC" "Samples/notes.txt" "test/samples/IMG_0002.jpg" "PLAN.md" "plan.md" \
  "IMG_1234.JPG" "photos/2026/11/2026-11-25_142233.jpg" "src/clip.mov" "docs/demo.MP4" \
  "test/IMG_0003.jpeg" "fixtures/a.jpg" "test/data/fixtures/b.heic" "tests/fixtures/samples/c.jpg" \
  "camera/raw.DNG" "clips/old.m4v" "phone/old.3gp" "export/img.heif" "test/fixtures.jpg" \
  "camera/IMG_0001.CR2" "camera/IMG_0002.cr3" "camera/DSC_0001.NEF" "camera/DSC00001.ARW" \
  "camera/DSCF0001.RAF" "camera/P0000001.ORF" "camera/P1000001.RW2" "camera/IMGP0001.PEF" \
  "camera/SAM_0001.SRW" "scans/old.tif" "scans/old.TIFF" "web/photo.webp" "web/photo.avif" \
  "web/photo.jxl" "video/clip.AVI" "video/clip.mkv" "video/00001.MTS" "video/00001.m2ts" \
  "video/clip.wmv" "video/clip.webm" "video/clip.mpg" "video/clip.mpeg" "video/clip.3g2" \
  "camera/IMG_0003.jfif" "camera/DSC_0002.NRW" "config.local.d/x.json" "prod.env/x.txt" ".env.d/x" \
  "PLAN.md~" ".PLAN.md.swp" "PLAN.md.orig" "#PLAN.md#" ".#PLAN.md" \
  ".env.example.local" ".env.example.bak" ".env.examples" \
  "testing/fixtures/x.jpg" "test/fixtures-real/x.jpg" \
  "camera/IMG_0001.HIF" "gopro/GOPR0001.GPR" "gopro/GL010001.LRV" "insta/IMG_0001.insp" \
  "insta/VID_0001.insv" "dji/DJI_0001.LRF" "camera/DSCF0001.MPO" "gopro/GOPR0001.THM" \
  "camera/CRW_0001.CRW" "camera/DSC00001.SR2" "camera/DSC00001.SRF" "camera/PICT0001.MRW" \
  "camera/IMG_0001.3FR" "camera/IMG_0001.fff" "camera/CF000001.IIQ" "camera/SDIM0001.X3F" \
  "camera/EPSN0001.ERF" "camera/DCP_0001.KDC" "camera/DCP_0001.DCR" "camera/IMG_0001.MEF" \
  "camera/IMG_0001.MOS" "camera/L1000001.RWL" "video/MOV001.TOD" "dvd/VTS_01_1.VOB" \
  "video/clip.m2t" "video/clip.MXF" "red/A001_C001.R3D" "cine/A001_0001.braw" \
  "camera/IMG_0001.xmp" "video/clip.srt" "video/MOV001.MOD" \
  "certs/client.p12" "certs/client.PFX" "android/release.jks" "android/debug.keystore" \
  "putty/me.ppk" ".envrc" "deploy/.envrc" \
  "Test/Fixtures/upper.JPG" "TESTS/fixtures/x.jpg" "test/Fixtures/x.jpg"; do
  new_repo
  stage "$path"
  refused "refuses $path" pc
done
for path in ".env.example" "deploy/.env.example" "x.env.example" "docs/private-notes.md" \
  "docs/secrets.md" "config/environment.ts" "stacks/edge/private" "docs/keys.md" \
  "host/setup/keyring-notes.md" \
  "test/fixtures/exif-basic.jpg" "test/fixtures/videos/utc-date.mov" "tests/fixtures/live.HEIC" \
  "docs/PLAN.md" "src/samples.ts" "docs/samples.md" "docs/samples" \
  "docs/screenshot.png" "src/photo.ts" "docs/demo.gif" "vitest.config.mts" "src/module.mts" \
  "planning.md" "test/fixtures/raw/sample.CR2" \
  "go.mod" "tools/go.mod" "src/legacy.mod" "test/fixtures/IMG_0001.xmp" "test/fixtures/clip.srt" \
  "test/fixtures/MOV001.MOD" "docs/keystore.md" "docs/envrc.md" "src/thm.ts"; do
  new_repo
  stage "$path"
  accepted "accepts $path" pc
done

# Each path is judged on its own: a bad path before a good one doesn't carry over.
new_repo
stage "private/a.md"
stage "zeta.md"
refused "refuses a private path staged with a clean one after it" pc
said "... names the private path" "private/a.md"
lacks "... and only that one" "zeta.md"

# The rules lower the letter case as ASCII. In a Turkish locale, awk would lower
# I to a dotless i, and PRIVATE/ would no longer read as private/.
new_repo
stage "PRIVATE/notes.md"
if [ "$(LC_ALL=tr_TR.UTF-8 awk 'BEGIN { print tolower("I") }' 2>/dev/null)" != i ]; then
  refused "refuses PRIVATE/notes.md in a Turkish locale too" \
    env LC_ALL=tr_TR.UTF-8 PATH="$nogl_path" sh "$hooks/pre-commit"
else
  skip "Turkish locale: awk here lowers I to i in it, so the case would show nothing"
fi

new_repo
stage "README.md"
stage "private/a.md"
stage "docs/b.md"
refused "refuses when one of several staged paths is private" pc
said "names the private path" "private/a.md"

new_repo
stage "private/old.md"
fixture_commit "a private file committed by mistake"
printf 'more\n' >>private/old.md && git add -f -- private/old.md ||
  { echo "setup failed: edit private/old.md" >&2; exit 1; }
refused "refuses an edit to a private file that is already committed" pc
said "... and names it" "private/old.md"
git rm -q --cached -- private/old.md || { echo "setup failed: git rm" >&2; exit 1; }
accepted "accepts removing a committed private file" pc

new_repo
stage "README.md"
refused "a failing git diff can't pass for no bad paths" \
  env SHIM_FAIL=diff-cached PATH="$shim_path" sh "$hooks/pre-commit"
said "... and the hook says it could not list them" "could not list the staged files"
accepted "... while the same shim, failing nothing, lets the commit through" \
  env SHIM_FAIL=none PATH="$shim_path" sh "$hooks/pre-commit"

new_repo
stage "README.md"
if [ "$hide_ok" = yes ]; then
  accepted "with gitleaks missing, a clean commit goes through" pc
  said "... with a warning that nothing was scanned" "gitleaks is not installed"
else
  skip "gitleaks missing: it can't be hidden from PATH here"
fi
: >"$STUB_LOG"
: >"$STUB_ENV"
accepted "with a clean gitleaks scan, the commit goes through" pc_stub
exactly "gitleaks gets exactly: git --pre-commit --staged --redact --no-banner --verbose --ignore-gitleaks-allow" \
  "$STUB_LOG" git --pre-commit --staged --redact --no-banner --verbose --ignore-gitleaks-allow
exactly "... at the top of the repository, with replace objects off" "$STUB_ENV" "top=$(git rev-parse --show-toplevel)" "prefix=" "no-replace=1" "config=unset" "config-toml=unset"
must mkdir -p sub
: >"$STUB_ENV"
accepted "run from a subfolder, the commit goes through" \
  sh -c 'cd sub && env PATH="$1" sh "$2/pre-commit"' sh "$stub_path" "$hooks"
exactly "... and gitleaks still runs at the top" "$STUB_ENV" "top=$(git rev-parse --show-toplevel)" "prefix=" "no-replace=1" "config=unset" "config-toml=unset"
refused "a gitleaks finding stops the commit" env PATH="$stub_path" STUB_EXIT=1 sh "$hooks/pre-commit"
refused "a gitleaks error stops the commit" env PATH="$stub_path" STUB_EXIT=2 sh "$hooks/pre-commit"

new_repo
stage "private/a.md"
: >"$STUB_LOG"
refused "with gitleaks installed, a private path is still refused" pc_stub
if [ -s "$STUB_LOG" ]; then not_ok "... before gitleaks runs"; else ok "... before gitleaks runs"; fi
if [ "$hide_ok" = yes ]; then
  refused "with gitleaks missing, a private path is still refused" pc
fi
refused "a failing tr can't hide a private path" env BADTR=convert PATH="$badtr_path" sh "$hooks/pre-commit"
said "... and the hook says it could not check" "could not check"
refused "nor can a failing control-character check" env BADTR=control PATH="$badtr_path" sh "$hooks/pre-commit"
said "... and the hook says it could not check" "could not check"

# The rules read one name per line, so a name with any control character is
# refused: a newline would split it in two (here into a fixtures path), and a
# trailing CR or tab would hide what it ends with.
for kind in DEL newline CR tab; do
  case $kind in
    DEL) name="docs/a${del}b.md" ;;
    newline) name=$nl_path ;;
    CR) name="deploy/.env$cr" ;;
    tab) name="deploy/.env$tab" ;;
  esac
  new_repo
  stage_name "$name"
  refused "a staged name with a $kind in it is refused" pc
  said "... and the hook says why" "control character"
done

# The hooks git runs must stay executable, or a Linux clone skips them.
for hook in commit-msg pre-commit pre-merge-commit pre-push; do
  new_repo
  must mkdir -p .githooks
  printf '#!/bin/sh\n' >".githooks/$hook" || { echo "setup failed: hook file" >&2; exit 1; }
  must git add ".githooks/$hook"
  must git update-index --chmod=-x ".githooks/$hook"
  refused "$hook staged without its executable bit is refused" pc
  said "... and named" ".githooks/$hook"
  must git update-index --chmod=+x ".githooks/$hook"
  accepted "... and staged as executable it goes through" pc
done
new_repo
stage "README.md"
refused "a failing ls-files can't pass for hooks with the right modes" \
  env SHIM_FAIL=ls-files PATH="$shim_path" sh "$hooks/pre-commit"
said "... and the hook says it could not read them" "could not read the modes"
refused "nor can a failing grep" env SHIM_FAIL=grep-modes PATH="$tool_path" sh "$hooks/pre-commit"
said "... and the hook says it could not check them" "could not check the modes"
accepted "... while the same shims, failing nothing, let the commit through" \
  env SHIM_FAIL=none PATH="$tool_path" sh "$hooks/pre-commit"

# The scan stand-in runs the git command gitleaks runs, so these show what
# gitleaks reads whatever the repository's config says.
new_repo
printf 'token %s\n' "$STUB_MARKER" >old.txt || { echo "setup failed: old" >&2; exit 1; }
must git add old.txt
fixture_commit "a marker already committed"
printf 'token %s\n' "$clean_text" >notes.txt || { echo "setup failed: notes" >&2; exit 1; }
must git add notes.txt
scan_accepted "(control) a clean staged change passes the scan, though an earlier commit holds the marker" pc_scan
new_repo
printf 'token %s\n' "$STUB_MARKER" >notes.txt || { echo "setup failed: notes" >&2; exit 1; }
must git add notes.txt
scan_refused "(control) the scan stand-in finds the marker in a staged file" pc_scan
must git config color.ui always
scan_refused "the scan still finds it when the repository's config turns color.ui on" pc_scan
must git config --unset color.ui
must git config color.diff always
scan_refused "... or color.diff" pc_scan
for setting in "color.ui always" "log.showRoot false" "log.showSignature true" "log.decorate full" \
  "format.pretty oneline" "diff.noprefix true" "diff.mnemonicPrefix true" "diff.relative true" "diff.srcPrefix x/" "diff.dstPrefix y/" "core.commitGraph true"; do
  # shellcheck disable=SC2086
  must git config $setting
done
STUB_EXIT=0
: >"$STUB_PINS"
accepted "(setup) the stand-in runs with all of them set" pc_stub
exactly "gitleaks' own git gets pinned output settings, whatever the repository's config says" \
  "$STUB_PINS" color.ui=never color.diff=never log.showRoot=true log.showSignature=false \
  log.decorate=false format.pretty=medium diff.noprefix=false diff.mnemonicPrefix=false \
  diff.relative=false diff.srcPrefix=a/ diff.dstPrefix=b/ core.commitGraph=false

new_repo
stage "README.md"
refused "a missing never-commit.awk stops the commit" env PATH="$nogl_path" sh "$work/noawk/pre-commit"
said "... and the hook says it could not check" "could not check"
must mkdir -p "$work/norepo"
cd "$work/norepo" || exit 1
refused "outside a repository, pre-commit refuses" \
  env GIT_CEILING_DIRECTORIES="$(winpath "$work")" PATH="$nogl_path" sh "$hooks/pre-commit"
lacks "... at its first step" "could not list refs/replace/"
fi

if want history-commit; then
echo "history: pre-commit sees the real objects"
new_repo
stage "README.md"
fixture_commit "clean"
clean=$(git rev-parse HEAD)
must git switch -q -c holder
stage "private/a.md"
fixture_commit "a commit that holds a private file"
holder=$(git rev-parse HEAD)
must git switch -q main
git replace "$clean" "$holder" || { echo "setup failed: git replace" >&2; exit 1; }
stage "private/a.md"
refused "a replace ref that makes HEAD look like it already has the private file is refused" pc
said "... and refs/replace/ is named" "refs/replace/"

new_repo
stage "README.md"
refused "GIT_REPLACE_REF_BASE in the environment stops a commit" \
  env GIT_REPLACE_REF_BASE=refs/elsewhere/ PATH="$nogl_path" sh "$hooks/pre-commit"
fixture_commit "first"
must mkdir -p .git/info
printf '%s\n' "$(git rev-parse HEAD)" >.git/info/grafts
refused "a graft file stops a commit" pc
said "... and is named" "graft"
rm -f .git/info/grafts
accepted "... and without it the commit goes through" pc
refused "GIT_GRAFT_FILE in the environment stops a commit" \
  env GIT_GRAFT_FILE="$work/no-such-grafts" PATH="$nogl_path" sh "$hooks/pre-commit"
said "... and the hook names the variable" "GIT_GRAFT_FILE is set"
refused "replace refs that can't be listed stop a commit" \
  env SHIM_FAIL=for-each-ref PATH="$shim_path" sh "$hooks/pre-commit"
said "... and the hook says so" "could not list refs/replace/"
refused "a graft file that can't be looked for stops a commit" \
  env SHIM_FAIL=git-path PATH="$shim_path" sh "$hooks/pre-commit"
said "... and the hook says so" "could not find the repository's graft file"
accepted "... and with nothing failing, the shim lets the commit through" \
  env SHIM_FAIL=none PATH="$shim_path" sh "$hooks/pre-commit"
fi

if want history-push; then
echo "history: pre-push sees the real objects"
new_repo
fixture_commit "first"
start=$(git rev-parse HEAD)
remote_has "$start" develop
stage "private/notes.md"
fixture_commit "add my notes"
bad=$(git rev-parse HEAD)
must git switch -q -c decoy "$start"
fixture_commit "add my notes"
decoy=$(git rev-parse HEAD)
must git switch -q main
git replace "$bad" "$decoy" || { echo "setup failed: git replace" >&2; exit 1; }
refused "a replace ref that swaps an outgoing commit for a clean one is refused" \
  pp "refs/heads/develop $bad refs/heads/develop $start"
said "... and refs/replace/ is named" "refs/replace/"
must git replace -d "$bad" >/dev/null
refused "... and without it, the real commit is refused for its private file" \
  pp "refs/heads/develop $bad refs/heads/develop $start"
said "... which is named" "private/notes.md"

new_repo
fixture_commit "first"
start=$(git rev-parse HEAD)
remote_has "$start" develop
stage "README.md"
fixture_commit "clean work"
clean=$(git rev-parse HEAD)
refused "GIT_REPLACE_REF_BASE in the environment stops a push" \
  pp_env GIT_REPLACE_REF_BASE=refs/elsewhere/ "refs/heads/develop $clean refs/heads/develop $start"
said "... and the hook names the variable" "GIT_REPLACE_REF_BASE is set"
refused "... even set to nothing" \
  pp_env GIT_REPLACE_REF_BASE= "refs/heads/develop $clean refs/heads/develop $start"
said "... (named)" "GIT_REPLACE_REF_BASE is set"
refused "a shallow check that fails stops a push" \
  pp_shim is-shallow "refs/heads/develop $clean refs/heads/develop $start"
said "... and says git could not tell" "could not tell"
accepted "... while the same shim, failing nothing, lets the push through" \
  pp_shim none "refs/heads/develop $clean refs/heads/develop $start"

new_repo
fixture_commit "first"
start=$(git rev-parse HEAD)
remote_has "$start" develop
stage "private/notes.md"
fixture_commit "add my notes"
must git rm -q -- private/notes.md
fixture_commit "remove my notes again"
tip=$(git rev-parse HEAD)
must mkdir -p .git/info
printf '%s %s\n' "$tip" "$start" >"$work/grafts"
cp "$work/grafts" .git/info/grafts
refused "a graft that hides an outgoing commit is refused" \
  pp "refs/heads/develop $tip refs/heads/develop $start"
said "... and is named" "graft"
rm -f .git/info/grafts
# a path git for Windows reads as it is, so the graft really applies without the check
grafts_file=$(cygpath -m "$work/grafts" 2>/dev/null) || grafts_file="$work/grafts"
refused "GIT_GRAFT_FILE in the environment stops a push" \
  pp_env GIT_GRAFT_FILE="$grafts_file" "refs/heads/develop $tip refs/heads/develop $start"
said "... and the hook names the variable" "GIT_GRAFT_FILE is set"
refused "... even set to nothing" pp_env GIT_GRAFT_FILE= "refs/heads/develop $tip refs/heads/develop $start"
said "... (named)" "GIT_GRAFT_FILE is set"
printf '%s\n' "$tip" >.git/shallow
refused "a shallow repository stops a push" pp "refs/heads/develop $tip refs/heads/develop $start"
said "... and says so" "shallow"
rm -f .git/shallow
refused "with none of these, the commit that added the private file is found" \
  pp "refs/heads/develop $tip refs/heads/develop $start"
said "... and named" "private/notes.md"

# A commit-graph file is a cache of each commit's parents that git trusts over the
# commits themselves, so one written to lie can hide a commit. The hooks turn it off
# for every git call, and keep any settings already given in the environment.
signing_repo
must git config core.commitGraph true
set_baseline ""
fixture_commit "the baseline"
base=$(git rev-parse HEAD)
set_baseline "$base
" -S
pub=$(git rev-parse HEAD)
remote_has "$pub" main
stage "docs/a.md"
fixture_commit "work on main"
tip=$(git rev-parse HEAD)
: >"$work/record"
run sh -c 'printf "%s\n" "$1" | env SHIM_RECORD="$2" SHIM_FAIL=none GIT_CONFIG_COUNT=1 \
  GIT_CONFIG_KEY_0=test.kept GIT_CONFIG_VALUE_0=yes PATH="$3" sh "$4/pre-push" origin "$5"' sh \
  "refs/heads/main $tip refs/heads/main $pub" "$work/record" "$shim_path" "$hooks" "$remote"
sort -u "$work/record" >"$work/record-sorted"
exactly "every git call that walks commits runs with the commit-graph off, and the settings already given kept" \
  "$work/record-sorted" "diff-tree commitGraph=false kept=yes" \
  "log-first-parent commitGraph=false kept=yes" "merge-base commitGraph=false kept=yes" \
  "rev-list commitGraph=false kept=yes"
# With no settings in the environment to begin with, the hook's own must reach git.
: >"$work/record"
run sh -c 'printf "%s\n" "$1" | env SHIM_RECORD="$2" SHIM_FAIL=none PATH="$3" sh "$4/pre-push" \
  origin "$5"' sh "refs/heads/main $tip refs/heads/main $pub" "$work/record" "$shim_path" "$hooks" \
  "$remote"
sort -u "$work/record" >"$work/record-sorted"
exactly "... also when the environment held no git settings before" \
  "$work/record-sorted" "diff-tree commitGraph=false kept=" \
  "log-first-parent commitGraph=false kept=" "merge-base commitGraph=false kept=" \
  "rev-list commitGraph=false kept="
refused "a GIT_CONFIG_COUNT that isn't a plain number stops a push" \
  sh -c 'printf "%s\n" "$1" | env GIT_CONFIG_COUNT=01 GIT_CONFIG_KEY_0=test.kept \
  GIT_CONFIG_VALUE_0=yes PATH="$2" sh "$3/pre-push" origin "$4"' sh \
  "refs/heads/develop $tip refs/heads/develop $zero" "$nogl_path" "$hooks" "$remote"
said "... and the hook names it" "GIT_CONFIG_COUNT"
accepted "... while the same push, with the count written plainly, goes through" \
  sh -c 'printf "%s\n" "$1" | env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=test.kept \
  GIT_CONFIG_VALUE_0=yes PATH="$2" sh "$3/pre-push" origin "$4"' sh \
  "refs/heads/develop $tip refs/heads/develop $zero" "$nogl_path" "$hooks" "$remote"
accepted "... and so does a count of 0" pp_count 0 "refs/heads/develop $tip refs/heads/develop $zero"
# git reads a count with leading blanks, a sign or leading zeros as a number, so
# these reach the hook's own check.
for value in +1 " 1" -0 00; do
  refused "a GIT_CONFIG_COUNT of '$value' stops a push" \
    pp_count "$value" "refs/heads/develop $tip refs/heads/develop $zero"
  said "... and the hook says why" "is not a plain number below 1000"
done
# Anything else git refuses itself, at the hook's first git call.
for value in abc -1 "1 "; do
  refused "a GIT_CONFIG_COUNT of '$value' stops a push" \
    pp_count "$value" "refs/heads/develop $tip refs/heads/develop $zero"
  said "... and git says why" "GIT_CONFIG_COUNT"
done
rm -f "$work/injected"
refused "a GIT_CONFIG_COUNT holding shell code stops a push" \
  pp_count '1;: >"$INJ";' "refs/heads/develop $tip refs/heads/develop $zero"
said "... and the count is named" "GIT_CONFIG_COUNT"
if [ -e "$work/injected" ]; then
  not_ok "... and the code never ran"
else
  ok "... and the code never ran"
fi

# A commit-graph that lies: it names the published commit as the last commit's
# parent, which hides the commit in between that added a private file.
new_repo
fixture_commit "first"
start=$(git rev-parse HEAD)
remote_has "$start" develop
stage "private/notes.md"
fixture_commit "add my notes"
must git rm -q -- private/notes.md
fixture_commit "remove my notes again"
tip=$(git rev-parse HEAD)
must git commit-graph write --reachable
graph_set_parent "$tip" "$start"
if [ "$(git rev-list --count "$tip" "^$start")" = 1 ] &&
  [ "$(git -c core.commitGraph=false rev-list --count "$tip" "^$start")" = 2 ]; then
  ok "(control) the rewritten commit-graph hides the commit that added the private file"
else
  not_ok "(control) the rewritten commit-graph hides the commit that added the private file"
fi
refused "a commit-graph that lies about a commit's parents can't hide an outgoing commit" \
  pp "refs/heads/develop $tip refs/heads/develop $start"
said "... so the private file is found" "private/notes.md"
fi

if want wired; then
echo "hooks wired through core.hooksPath"
new_repo
must git config core.hooksPath "$hooks"
stage "private/a.md"
refused "git commit runs pre-commit and refuses a private path" \
  env PATH="$nogl_path" git commit -q -m "Add notes"
if git rev-parse -q --verify HEAD >/dev/null; then
  not_ok "... and nothing was committed"
else
  ok "... and nothing was committed"
fi
new_repo
must git config core.hooksPath "$hooks"
stage "a.txt"
refused "git commit runs commit-msg and refuses an attribution trailer" \
  env PATH="$nogl_path" git commit -q -m "Add a" -m "$trailer"
if git rev-parse -q --verify HEAD >/dev/null; then
  not_ok "... and nothing was committed"
else
  ok "... and nothing was committed"
fi
accepted "a clean git commit goes through both hooks" env PATH="$nogl_path" git commit -q -m "Add a"

must git switch -q -c feature/z
stage "private/z.md"
fixture_commit "a private file on a branch"
must git switch -q main
before=$(git rev-parse HEAD)
refused "git merge runs pre-merge-commit and refuses a private path" \
  env PATH="$nogl_path" git merge -q --no-ff -m "Merge feature/z" feature/z
if [ "$(git rev-parse HEAD)" = "$before" ]; then
  ok "... and nothing was merged"
else
  not_ok "... and nothing was merged"
fi
git merge --abort >/dev/null 2>&1

new_repo
must git config core.hooksPath "$hooks"
stage "a.txt"
env PATH="$nogl_path" git commit -q -m "Add a" </dev/null 2>/dev/null ||
  { echo "setup failed" >&2; exit 1; }
must git switch -q -c feature/y
stage "docs/y.md"
env PATH="$nogl_path" git commit -q -m "Add y" </dev/null 2>/dev/null ||
  { echo "setup failed" >&2; exit 1; }
must git switch -q main
accepted "a clean merge goes through pre-merge-commit" \
  env PATH="$nogl_path" git merge -q --no-ff -m "Merge feature/y" feature/y

# commit -a and commit -- <path> build their own index and hand the hooks its name in
# GIT_INDEX_FILE, so pre-commit must read that one.
new_repo
must git config core.hooksPath "$hooks"
stage "private/old.md"
stage "README.md"
fixture_commit "a private file committed by mistake"
before=$(git rev-parse HEAD)
printf 'more\n' >>private/old.md || { echo "setup failed: edit private/old.md" >&2; exit 1; }
refused "git commit -a runs pre-commit on the index it builds and refuses an edit to a private file" \
  env PATH="$nogl_path" git commit -q -a -m "Edit the notes"
refused "... and so does git commit -- <path>" \
  env PATH="$nogl_path" git commit -q -m "Edit the notes" -- private/old.md
if [ "$(git rev-parse HEAD)" = "$before" ]; then
  ok "... and nothing was committed"
else
  not_ok "... and nothing was committed"
fi
must git checkout -q -- private/old.md
printf 'more\n' >>README.md || { echo "setup failed: edit README.md" >&2; exit 1; }
accepted "git commit -a with a clean edit goes through" \
  env PATH="$nogl_path" git commit -q -a -m "Edit the readme"
printf 'token %s\n' "$STUB_MARKER" >>README.md || { echo "setup failed: edit README.md" >&2; exit 1; }
scan_refused "git commit -a hands gitleaks the index it builds, so a secret in an edit is found" \
  env STUB_SCAN=yes PATH="$stub_path" git commit -q -a -m "Edit the readme again"

new_repo
must git config core.hooksPath "$hooks"
fixture_commit "first"
start=$(git rev-parse HEAD)
remote_has "$start" develop
stage "private/notes.md"
fixture_commit "add my notes"
printf '%s\n' "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start" >.git/push-input
refused "git hook run pre-push finds the hook through core.hooksPath and refuses a private path" \
  env PATH="$nogl_path" git hook run --to-stdin=.git/push-input pre-push -- \
  origin "$remote"
said "... and names it" "private/notes.md"
must git switch -q -c clean "$start"
stage "docs/clean.md"
fixture_commit "clean work"
printf '%s\n' "refs/heads/clean $(git rev-parse HEAD) refs/heads/clean $zero" >.git/push-input
accepted "... and lets a clean push through" \
  env PATH="$nogl_path" git hook run --to-stdin=.git/push-input pre-push -- \
  origin "$remote"

# A real git push hands pre-push the remote's name, its URL and the ref lines that
# git builds itself, and stops when the hook refuses.
new_repo
must git config core.hooksPath "$hooks"
must git remote add origin "$remote"
fixture_commit "first"
remote_has HEAD develop
stage "docs/clean.md"
fixture_commit "clean work"
clean=$(git rev-parse HEAD)
accepted "git push runs pre-push and lets a clean push through" \
  env PATH="$nogl_path" git push -q origin HEAD:refs/heads/develop
if [ "$(git -C "$remote" rev-parse refs/heads/develop)" = "$clean" ]; then
  ok "... and the remote has it"
else
  not_ok "... and the remote has it"
fi
stage "private/notes.md"
fixture_commit "add my notes"
refused "git push runs pre-push and refuses a private path" \
  env PATH="$nogl_path" git push -q origin HEAD:refs/heads/develop
said "... and names it" "private/notes.md"
if [ "$(git -C "$remote" rev-parse refs/heads/develop)" = "$clean" ]; then
  ok "... and the remote is left as it was"
else
  not_ok "... and the remote is left as it was"
fi
fi

if want pre-push-main; then
echo "pre-push: signatures on main"
signing_repo
set_baseline ""
first=$(git rev-parse HEAD)
fixture_commit "the baseline"
base=$(git rev-parse HEAD)
set_baseline "$base
" -S
pub=$(git rev-parse HEAD)
remote_has "$pub" main
fixture_commit "unsigned work on main"
tip=$(git rev-parse HEAD)

refused "an unsigned commit after the published baseline is refused" \
  pp "refs/heads/main $tip refs/heads/main $pub"
said "... and listed" "$(git rev-parse --short "$tip")"
refused "a tr that fails on the remote's baseline can't make it read as empty" \
  pp_tool tr-baseline "refs/heads/main $tip refs/heads/main $pub"
said "... and the hook says it could not read it" "could not read .githooks/signed-baseline on the remote's main"
refused "nor can a failing sed" pp_tool sed-baseline "refs/heads/main $tip refs/heads/main $pub"
said "... and the hook says it could not read it" "could not read .githooks/signed-baseline on the remote's main"
refused "nor a failing ls-tree" pp_shim ls-tree "refs/heads/main $tip refs/heads/main $pub"
said "... and the hook says it could not read it" "could not read .githooks/signed-baseline on the remote's main"
refused "nor a failing tr -d" pp_tool tr-flat "refs/heads/main $tip refs/heads/main $pub"
said "... and the hook says it could not read it" "could not read .githooks/signed-baseline on the remote's main"
STUB_EXIT=0
refused "with gitleaks installed, an unsigned commit on main is still refused" \
  pp_stub "refs/heads/main $tip refs/heads/main $pub"
said "... and listed" "$(git rev-parse --short "$tip")"
: >.githooks/signed-baseline
refused "an empty baseline in the working tree changes nothing" \
  pp "refs/heads/main $tip refs/heads/main $pub"
must git checkout -q -- .githooks/signed-baseline

must git reset -q --hard "$pub"
set_baseline ""
refused "an unsigned commit can't empty the published baseline" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $pub"
must git reset -q --hard "$pub"
set_baseline "" -S
accepted "... a signed one can" pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $pub"
must git reset -q --hard "$pub"
set_baseline "not-a-commit" -S
refused "a signed commit can't put a malformed baseline over the remote's" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $pub"
said "... and the hook says what it must hold" "one full commit hash"
must git reset -q --hard "$pub"
must git rm -q -- .githooks/signed-baseline
fixture_commit "remove the baseline file"
refused "an unsigned commit can't delete the published baseline" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $pub"
said "... and it is listed as needing a signature" "needs a good signature"
must git reset -q --hard "$pub"
fixture_commit "unsigned work the new baseline would skip"
skipped_over=$(git rev-parse HEAD)
set_baseline "$skipped_over
" -S
refused "a signed commit can't move the baseline past an unsigned one before it" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $pub"
said "... which is listed" "$(git rev-parse --short "$skipped_over")"

must git reset -q --hard "$pub"
git -c user.signingkey="$work/otherkey" commit -q --no-verify --allow-empty -S \
  -m "signed with a key that isn't allowed" </dev/null || { echo "setup failed" >&2; exit 1; }
refused "a commit signed with a key that isn't allowed is refused" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $pub"
must git config gpg.ssh.program "$fake_keygen"
if [ "$(git log -1 --format=%G? 2>/dev/null)" = G ]; then
  ok "(control) without a pin, the repo's fake ssh-keygen does make git call it good"
else
  not_ok "(control) without a pin, the repo's fake ssh-keygen does make git call it good"
fi
refused "... also when the repo's config names a program that vouches for any signature" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $pub"
must git config --unset gpg.ssh.program

# git picks the verifier from the signature's armor, so each program is pinned.
for kind in openpgp x509; do
  if [ "$kind" = x509 ]; then armor="SIGNED MESSAGE" key=gpg.x509.program; else
    armor="PGP SIGNATURE" key=gpg.program; fi
  must git reset -q --hard "$pub"
  FAKE_ARMOR=$armor git -c gpg.format=$kind -c "$key=$fake_gpg" -c user.signingkey=test@example.com \
    commit -q --no-verify --allow-empty -S -m "signed by a fake $kind program" </dev/null ||
    { echo "setup failed: a fake $kind signature" >&2; exit 1; }
  must git config "$key" "$fake_gpg"
  if [ "$(git log -1 --format=%G? 2>/dev/null)" = G ]; then
    ok "(control) without a pin, the repo's fake $kind program does make git call it good"
  else
    not_ok "(control) without a pin, the repo's fake $kind program does make git call it good"
  fi
  refused "... and an $kind signature is refused when the repo's config names a program that vouches for it" \
    pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $pub"
  must git config --unset "$key"
done

must git reset -q --hard "$pub"
fixture_commit "a signed commit" -S
good=$(git rev-parse HEAD)
accepted "a commit with a good signature after the baseline goes through" \
  pp "refs/heads/main $good refs/heads/main $pub"
refused "a grep that fails on the signatures can't pass for all signed" \
  pp_tool grep-signatures "refs/heads/main $good refs/heads/main $pub"
said "... and the hook says it could not check them" "could not check the signatures on main"
accepted "... while the same shim, failing nothing, lets it through" \
  pp_tool none "refs/heads/main $good refs/heads/main $pub"
refused "signatures that can't be read are refused" \
  pp_shim log-signatures "refs/heads/main $good refs/heads/main $pub"
said "... and the hook says so" "could not read the signatures on main"
accepted "... while the git shim, failing nothing, lets it through" \
  pp_shim none "refs/heads/main $good refs/heads/main $pub"
must git config --global --unset gpg.ssh.allowedSignersFile
refused "without gpg.ssh.allowedSignersFile the signature can't be checked, so it's refused" \
  pp "refs/heads/main $good refs/heads/main $pub"
said "... with a hint" "allowedSignersFile is not set"
must git config gpg.ssh.allowedSignersFile "$work/allowed_signers"
refused "... also when only the repository's own config names the allowed signers" \
  pp "refs/heads/main $good refs/heads/main $pub"
must git config --unset gpg.ssh.allowedSignersFile
must git config --global gpg.ssh.allowedSignersFile allowed_signers
must cp "$work/allowed_signers" allowed_signers
refused "a relative allowedSignersFile in the global config is refused" \
  pp "refs/heads/main $good refs/heads/main $pub"
said "... and the hook says it must be absolute" "absolute path"
must rm -f allowed_signers
must git config --global gpg.ssh.allowedSignersFile "$(winpath "$work/allowed_signers")"

# Who may sign is decided by the global config, never the repository's.
must git reset -q --hard "$pub"
git -c user.signingkey="$work/otherkey" commit -q --no-verify --allow-empty -S \
  -m "signed with a key only this repository trusts" </dev/null || { echo "setup failed" >&2; exit 1; }
printf 'test@example.com %s\n' "$(cut -d ' ' -f 1,2 "$work/otherkey.pub")" >"$work/repo_signers" ||
  { echo "setup failed: repo_signers" >&2; exit 1; }
must git config gpg.ssh.allowedSignersFile "$(winpath "$work/repo_signers")"
if [ "$(git log -1 --format=%G? 2>/dev/null)" = G ]; then
  ok "(control) the repository's own allowed signers do make git call it good"
else
  not_ok "(control) the repository's own allowed signers do make git call it good"
fi
refused "... but pre-push still refuses it" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $pub"
must git config --unset gpg.ssh.allowedSignersFile

# git stores a message's bytes as given, so a subject need not be valid UTF-8. The
# signature check must still see the commit in a UTF-8 locale.
must git reset -q --hard "$pub"
printf 'Tidy caf\351 notes\n' >"$work/latin1-msg" || { echo "setup failed: message" >&2; exit 1; }
git -c i18n.commitEncoding=UTF-8 commit -q --no-verify --allow-empty -F "$work/latin1-msg" \
  </dev/null 2>/dev/null || { echo "setup failed: latin1 commit" >&2; exit 1; }
if utf8_locale; then
  refused "an unsigned commit whose subject isn't valid UTF-8 is refused in a UTF-8 locale" \
    pp_env LC_ALL=C.UTF-8 "refs/heads/main $(git rev-parse HEAD) refs/heads/main $pub"
  said "... and listed" "$(git rev-parse --short HEAD)"
else
  skip "a subject that isn't valid UTF-8: C.UTF-8 isn't a locale here"
fi

must git reset -q --hard "$pub"
must git switch -q -c develop
fixture_commit "feature work, unsigned"
dev=$(git rev-parse HEAD)
must git switch -q main
git merge -q --no-ff -S -m "Merge branch 'develop'" develop </dev/null ||
  { echo "setup failed: signed merge" >&2; exit 1; }
accepted "a signed merge covers the unsigned commits it brings in" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $pub"
must git reset -q --hard "$pub"
git merge -q --ff-only develop </dev/null || { echo "setup failed: fast-forward" >&2; exit 1; }
refused "fast-forwarding main to unsigned commits is refused" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $pub"

accepted "pushing main at the signed commit that records the baseline goes through" \
  pp "refs/heads/main $pub refs/heads/main $base"
refused "a main that doesn't contain the published baseline is refused" \
  pp "refs/heads/main $first refs/heads/main $pub"
refused "pushing develop to main (develop:main) gets the main checks" \
  pp "refs/heads/develop $dev refs/heads/main $pub"
refused "the main checks ignore letter case in the ref name" \
  pp "refs/heads/develop $dev refs/heads/MAIN $pub"
accepted "unsigned commits on develop go through" pp "refs/heads/develop $dev refs/heads/develop $pub"
refused "one bad ref stops the whole push" \
  pp "refs/heads/develop $dev refs/heads/develop $pub" "refs/heads/develop $dev refs/heads/main $pub"
refused "... also when the bad ref comes first" \
  pp "refs/heads/develop $dev refs/heads/main $pub" "refs/heads/develop $dev refs/heads/develop $pub"
refused "deleting main is refused" pp "(delete) $zero refs/heads/main $pub"
accepted "deleting another branch is allowed" pp "(delete) $zero refs/heads/feature/old $pub"
refused "input that isn't a commit hash is refused" pp "refs/heads/main not-a-sha refs/heads/main $pub"
said "... and the hook says why" "unexpected input"
refused "a remote hash that isn't a commit hash is refused" \
  pp "refs/heads/develop $dev refs/heads/develop not-a-sha"
said "... and the hook says why" "unexpected input"
refused "a push line without its hashes is refused" pp "refs/heads/develop"
said "... and the hook says why" "unexpected input"
refused "... and so is one without the remote's hash" pp "refs/heads/develop $dev refs/heads/develop"
said "... and the hook says why" "unexpected input"
refused "a ref name in place of a hash is refused" pp "refs/heads/develop HEAD refs/heads/develop $pub"
refused "a remote main that isn't in this repository is refused" \
  pp "refs/heads/main $good refs/heads/main 1111111111111111111111111111111111111111"
said "... with a hint to fetch" "Fetch"
fi

if want pre-push-baseline; then
echo "pre-push: the baseline is read from main"
signing_repo
set_baseline ""
first=$(git rev-parse HEAD)
fixture_commit "the baseline"
base=$(git rev-parse HEAD)

fixture_commit "unsigned work"
accepted "an empty baseline on both mains lets main through" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $first"
said "... with a warning" "signed-baseline is empty"

must git reset -q --hard "$base"
set_baseline "# the baseline goes here once signing works
"
accepted "a baseline with only a comment counts as empty" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $first"

must git reset -q --hard "$base"
set_baseline "$base
"
refused "when main is new on the remote, the pushed main's baseline applies" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $zero"
said "... so the unsigned commit after it is refused" "needs a good signature"
pushed_main=$(git rev-parse HEAD)
must git switch -q -c elsewhere "$first"
refused "the baseline is read from the main being pushed, not from the checkout" \
  pp "refs/heads/main $pushed_main refs/heads/main $zero"
said "... so the unsigned commit after it is still refused" "needs a good signature"
must git switch -q main
must git reset -q --hard "$base"
set_baseline "$base
" -S
accepted "... and a new main signed after its baseline goes through" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $zero"

must git reset -q --hard "$base"
must git rm -q -- .githooks/signed-baseline
fixture_commit "remove the baseline file"
refused "a main without the baseline file is refused" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $first"
said "... with a hint to restore it" "missing"

must git reset -q --hard "$base"
set_baseline "not-a-commit"
refused "a malformed baseline is refused" pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $first"
said "... and the hook says what it must hold" "one full commit hash"
must git reset -q --hard "$base"
set_baseline "0123456789abcdef0123456789abcdef01234567"
refused "a baseline naming an unknown commit is refused" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $first"
said "... with a hint to fetch it" "not in this repository"
must git reset -q --hard "$base"
set_baseline "$(git rev-parse --short "$base")"
refused "a short hash in the baseline is refused" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $first"
said "... and the hook says what it must hold" "one full commit hash"
must git reset -q --hard "$base"
set_baseline "$base
$first
"
refused "two hashes in the baseline are refused" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $first"
said "... and the hook says what it must hold" "one full commit hash"

must git reset -q --hard "$base"
cr=$(printf '\r')
upper=$(printf '%s' "$base" | tr 'a-f' 'A-F')
set_baseline "  $upper $tab $cr
" -S
accepted "the baseline may have upper case, spaces, a tab and CRLF" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $first"

must git reset -q --hard "$base"
link=$(printf '%s\n' "$base" | git hash-object -w --stdin) &&
  git update-index --cacheinfo "120000,$link,.githooks/signed-baseline" ||
  { echo "setup failed: symlink baseline" >&2; exit 1; }
fixture_commit "the baseline as a symlink" -S
linked=$(git rev-parse HEAD)
refused "a baseline that is a symlink is refused" \
  pp "refs/heads/main $linked refs/heads/main $first"
said "... and the hook says it could not read it" "could not read .githooks/signed-baseline in the main being pushed"
set_baseline ""
refused "a remote main whose baseline can't be read is refused, not taken as empty" \
  pp "refs/heads/main $(git rev-parse HEAD) refs/heads/main $linked"
said "... and the hook says which main" "on the remote's main"

must git reset -q --hard "$base"
set_baseline "$base
# a comment that makes this blob unique
" -S
unread=$(git rev-parse HEAD)
blob=$(git rev-parse "$unread:.githooks/signed-baseline")
rm -f ".git/objects/$(printf '%s' "$blob" | cut -c1-2)/$(printf '%s' "$blob" | cut -c3-)"
if git cat-file -e "$blob" 2>/dev/null; then
  skip "an unreadable baseline: its object could not be removed"
else
  refused "a baseline that can't be read is refused, not taken as empty" \
    pp "refs/heads/main $unread refs/heads/main $first"
  said "... and the hook says so" "could not read .githooks/signed-baseline in the main being pushed"
fi
fi

if want modes; then
echo "file modes in this checkout"
: >"$work/out"
if top=$(git -C "$hooks" rev-parse --show-toplevel 2>/dev/null); then
  for hook in commit-msg pre-commit pre-merge-commit pre-push test.sh; do
    mode=$(git -C "$top" ls-files -s -- ".githooks/$hook" | cut -d ' ' -f 1)
    if [ "$mode" = 100755 ]; then
      ok "$hook is tracked as executable, so git on Linux runs it"
    else
      not_ok "$hook is tracked as executable (mode: ${mode:-not tracked}; stage it with git add --chmod=+x)"
    fi
  done
  # The hooks read these, and refuse every commit and push (or, for signed-baseline,
  # every push of main) without them.
  for file in real-history.sh never-commit.awk signed-baseline; do
    if git -C "$top" ls-files --error-unmatch -- ".githooks/$file" >/dev/null 2>&1; then
      ok "$file is tracked, so a fresh clone's hooks can read it"
    else
      not_ok "$file is tracked, so a fresh clone's hooks can read it (stage it with git add)"
    fi
  done
  if git -C "$top" ls-files --error-unmatch -- .gitattributes >/dev/null 2>&1; then
    ok ".gitattributes is tracked, so a fresh clone checks the hooks out with LF"
  else
    not_ok ".gitattributes is tracked, so a fresh clone checks the hooks out with LF (stage it with git add)"
  fi
  # Git for Windows' sh can't run a script with CRLF line endings. .gitattributes
  # keeps these LF, in the index and in the working tree.
  for file in commit-msg pre-commit pre-merge-commit pre-push test.sh real-history.sh \
    never-commit.awk; do
    eol=$(git -C "$top" ls-files --eol -- ".githooks/$file")
    read -r in_index in_tree _ <<EOF
$eol
EOF
    if [ "$in_index" = i/lf ] && [ "$in_tree" = w/lf ]; then
      ok "$file has LF line endings, in the index and on disk"
    else
      not_ok "$file has LF line endings, in the index and on disk (git ls-files --eol: ${eol:-not tracked})"
    fi
  done
elif [ -e "$hooks/../.git" ]; then
  # in a checkout, a skip would let a missing mode or file pass unseen
  not_ok "file modes: git could not read the checkout this folder is in"
else
  skip "file modes: the hooks folder is not in a git checkout here"
fi
# A copy of the suite outside any checkout skips its mode checks: that passes
# locally, and fails where CI is set.
if [ -z "${TEST_SH_INNER-}" ]; then
  must mkdir -p "$work/copy"
  must cp "$hooks/test.sh" "$hooks/commit-msg" "$hooks/pre-commit" "$hooks/pre-push" \
    "$hooks/real-history.sh" "$work/copy/"
  accepted "(control) a skip passes where CI isn't set" \
    env -u CI TEST_SH_INNER=1 sh "$work/copy/test.sh" commit-msg modes
  said "... and is counted as a skip" ", 1 skipped"
  refused "a skip fails the run where CI is set" \
    env CI=true TEST_SH_INNER=1 sh "$work/copy/test.sh" commit-msg modes
  said "... and says why" "CI is set"
fi
fi

if want pre-push-outgoing; then
echo "pre-push: every outgoing commit"
new_repo
fixture_commit "first"
remote_has HEAD develop
must git switch -q -c feature/notes
stage "private/notes.md"
fixture_commit "add my notes"
refused "an outgoing commit that adds private/ is refused" \
  pp "refs/heads/feature/notes $(git rev-parse HEAD) refs/heads/feature/notes $zero"
said "... and the path is named" "private/notes.md"
STUB_EXIT=0
refused "... also with gitleaks installed" \
  pp_stub "refs/heads/feature/notes $(git rev-parse HEAD) refs/heads/feature/notes $zero"
said "... and the path is named" "private/notes.md"
refused "a failing tr can't hide it" \
  pp_badtr convert "refs/heads/feature/notes $(git rev-parse HEAD) refs/heads/feature/notes $zero"
said "... and the hook says it could not check" "could not check"
refused "nor can a failing control-character check" \
  pp_badtr control "refs/heads/feature/notes $(git rev-parse HEAD) refs/heads/feature/notes $zero"
said "... and the hook says it could not check" "could not check"
refused "a missing never-commit.awk stops the push" \
  pp_with "$nogl_path" "$work/noawk/pre-push" "refs/heads/feature/notes $(git rev-parse HEAD) refs/heads/feature/notes $zero"
said "... and the hook says it could not check" "could not check"
must git rm -q -- private/notes.md
fixture_commit "remove my notes again"
refused "a private file added and removed again is still refused" \
  pp "refs/heads/feature/notes $(git rev-parse HEAD) refs/heads/feature/notes $zero"

new_repo
fixture_commit "first"
remote_has HEAD develop
stage "PRIVATE/notes.md"
fixture_commit "add my notes"
if [ "$(LC_ALL=tr_TR.UTF-8 awk 'BEGIN { print tolower("I") }' 2>/dev/null)" != i ]; then
  refused "an outgoing PRIVATE/ is refused in a Turkish locale too" \
    pp_env LC_ALL=tr_TR.UTF-8 "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~1)"
else
  skip "Turkish locale: awk here lowers I to i in it, so the case would show nothing"
fi

new_repo
fixture_commit "first"
remote_has HEAD develop
stage "private/café.md"
fixture_commit "notes with a non-ASCII name"
refused "an outgoing private path with a non-ASCII name is refused" \
  pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~1)"
said "... and named" "private/caf"

new_repo
stage "private/first-notes.md"
fixture_commit "a first commit that adds private notes"
refused "a first commit (no parent) that adds private/ is refused" \
  pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $zero"

new_repo
fixture_commit "first"
start=$(git rev-parse HEAD)
must git switch -q -c feature/z
stage "docs/z.md"
fixture_commit "feature work"
git switch -q main || { echo "setup failed: switch main" >&2; exit 1; }
git merge -q --no-ff --no-commit feature/z </dev/null >"$work/out" 2>&1 ||
  { echo "setup failed: merge feature/z" >&2; cat "$work/out" >&2; exit 1; }
stage "private/merge-notes.md"
fixture_commit "Merge feature/z"
git rev-parse -q --verify HEAD^2 >/dev/null || { echo "setup failed: no merge commit" >&2; exit 1; }
refused "a private file added in a merge commit itself is refused" \
  pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"

new_repo
stage "private/old.md"
fixture_commit "an old mistake the remote already has"
remote_has HEAD develop
printf 'more\n' >>private/old.md && git add -f -- private/old.md ||
  { echo "setup failed: edit private/old.md" >&2; exit 1; }
fixture_commit "edit the old mistake"
refused "an outgoing edit to a private file the remote already has is refused" \
  pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~1)"
said "... and the path is named" "private/old.md"
remote_has HEAD develop
git rm -q -- private/old.md || { echo "setup failed: git rm" >&2; exit 1; }
fixture_commit "remove the old mistake"
accepted "an outgoing commit that only deletes a private file goes through" \
  pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~1)"

new_repo
fixture_commit "first"
remote_has HEAD develop
stage "docs/a.md"
fixture_commit "second"
out="refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~1)"
refused "a commit whose files can't be listed is refused" pp_shim diff-tree "$out"
said "... and the hook says so" "could not list the files in commit"
refused "a commit whose message can't be read is refused" pp_shim log-message "$out"
said "... and the hook says so" "could not read the message of commit"
refused "nor one whose raw object can't be read" pp_shim cat-file-commit "$out"
said "... and the hook says so" "could not read the message of commit"
refused "nor one whose raw message can't be cut from its header" pp_tool sed-header "$out"
said "... and the hook says so" "could not read the message of commit"
accepted "... while the same shim, failing nothing, lets the push through" pp_shim none "$out"

# No outgoing commit may carry an anthropic.com address (or a subdomain's) as its
# author or committer. pre-push-messages has the cases that only one of the hook's
# two reads (the decoded address, the raw header line) can see.
new_repo
fixture_commit "first"
start=$(git rev-parse HEAD)
remote_has "$start" develop
fixture_commit "work" --author="Helper <helper@anthropic.com>"
refused "an outgoing commit authored at anthropic.com is refused" \
  pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"
said "... and the hook names the commit" "$(git rev-parse HEAD)"
said "... and says why" "anthropic.com"
must git reset -q --hard "$start"
must env GIT_COMMITTER_EMAIL=bot@mail.Anthropic.COM git commit -q --no-verify --allow-empty -m "work"
refused "an outgoing commit committed at a subdomain of anthropic.com, in any letter case, is refused" \
  pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"
said "... and the hook says why" "anthropic.com"
must git reset -q --hard "$start"
must env GIT_COMMITTER_EMAIL=ops@anthropic.com.example.org git commit -q --no-verify \
  --allow-empty --author="Alex <alex@notanthropic.com>" -m "work"
out="refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"
accepted "addresses that only look like anthropic.com go through" pp "$out"
refused "a commit whose author can't be read is refused" pp_shim log-emails "$out"
said "... and the hook says so" "could not read the author and committer of commit"
refused "nor can a failing grep pass for a clean address" pp_tool grep-emails "$out"
said "... and the hook says so" "could not check the author and committer of commit"
accepted "... while the same shim, failing nothing, lets the push through" pp_tool none "$out"

# datestamp's own rules hold for every outgoing commit too: real photos and videos,
# samples/, and the private brief at the top never leave this machine.
for path in "samples/IMG_0001.HEIC" "PLAN.md" "photos/2026/11/2026-11-25_142233.jpg" "src/clip.mov"; do
  new_repo
  fixture_commit "first"
  remote_has HEAD develop
  stage "$path"
  fixture_commit "add $path"
  refused "an outgoing commit that adds $path is refused" \
    pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~1)"
  said "... and the path is named" "$path"
done
new_repo
fixture_commit "first"
remote_has HEAD develop
stage "test/fixtures/exif-basic.jpg"
fixture_commit "add a synthetic fixture"
accepted "an outgoing commit that adds a photo under test/fixtures/ goes through" \
  pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~1)"

new_repo
fixture_commit "first"
remote_has HEAD develop
fixture_commit "Add the hooks" -m "$trailer"
refused "an outgoing commit with AI attribution in its message is refused" \
  pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~1)"
STUB_EXIT=0
refused "... also with gitleaks installed" \
  pp_stub "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~1)"
buried=$(git rev-parse HEAD)
fixture_commit "clean work on top"
refused "... also when a clean commit sits on top of it" \
  pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~2)"
said "... and the buried commit is named" "commit $buried: its message was refused"
must git reset -q --hard "$buried"
must git config i18n.logOutputEncoding UTF-16
if git log -1 --format=%B 2>/dev/null | grep -qi 'co-authored-by'; then
  not_ok "(control) with i18n.logOutputEncoding=UTF-16, git log no longer shows the trailer as plain text"
else
  ok "(control) with i18n.logOutputEncoding=UTF-16, git log no longer shows the trailer as plain text"
fi
refused "... also when i18n.logOutputEncoding would re-encode the message" \
  pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~1)"
must git config --unset i18n.logOutputEncoding
# A commit's own encoding header names how its message is stored, and git re-encodes
# it for %B. A header that doesn't match the bytes must not hide the trailer. Two
# lengths, since an odd byte count makes UTF-16 decoding fail outright. Each one
# sits right on what the remote has, so it is the only outgoing commit.
must git reset -q --hard "$buried~1"
for subject in "Add the hooks" "Add the hooks."; do
  git -c i18n.commitEncoding=UTF-16 commit -q --no-verify --allow-empty -m "$subject" -m "$trailer" \
    </dev/null 2>/dev/null || { echo "setup failed: UTF-16 header commit" >&2; exit 1; }
  refused "a commit whose header names another encoding is still checked ($subject)" \
    pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~1)"
  must git reset -q --hard HEAD~1
done
refused "a ref naming an object that isn't here is refused" \
  pp "refs/heads/develop 2222222222222222222222222222222222222222 refs/heads/develop $zero"
said "... and the hook says why" "not a commit"

new_repo
fixture_commit "first"
remote_has HEAD develop
stage "private/notes.md"
tree=$(git write-tree)
blob=$(git rev-parse :private/notes.md)
git tag -a -m "a tag of a tree" treetag "$tree" || { echo "setup failed: tag" >&2; exit 1; }
git tag -a -m "a release" v1 HEAD || { echo "setup failed: tag" >&2; exit 1; }
refused "a ref that points at a tree is refused" pp "refs/tags/notes $tree refs/tags/notes $zero"
said "... and the hook says why" "not a commit"
refused "a ref that points at a blob is refused" pp "refs/tags/notes $blob refs/tags/notes $zero"
said "... and the hook says why" "not a commit"
refused "an annotated tag of a tree is refused" \
  pp "refs/tags/treetag $(git rev-parse treetag) refs/tags/treetag $zero"
said "... and the hook says why" "not a commit"
accepted "an annotated tag of a commit goes through" pp "refs/tags/v1 $(git rev-parse v1) refs/tags/v1 $zero"

# A tag's own message is published with it, and rev-list only sees commits.
git tag -a -m "Release notes

$trailer" attributed HEAD || { echo "setup failed: tag" >&2; exit 1; }
git tag -a -m "Notes, $gen1 $gen2" generated HEAD || { echo "setup failed: tag" >&2; exit 1; }
git tag -a -m "a clean tag of a tag" nested attributed 2>/dev/null ||
  { echo "setup failed: nested tag" >&2; exit 1; }
git tag -a -m "a clean tag of a clean tag" nested-clean v1 2>/dev/null ||
  { echo "setup failed: nested tag" >&2; exit 1; }
refused "an annotated tag with AI attribution in its message is refused" \
  pp "refs/tags/attributed $(git rev-parse attributed) refs/tags/attributed $zero"
said "... and the hook names the tag" "tag $(git rev-parse attributed): its message was refused"
STUB_EXIT=0
refused "... also with gitleaks installed" \
  pp_stub "refs/tags/attributed $(git rev-parse attributed) refs/tags/attributed $zero"
refused "... also with a generated-with line" \
  pp "refs/tags/generated $(git rev-parse generated) refs/tags/generated $zero"
refused "a clean tag of a tag whose message carries attribution is refused" \
  pp "refs/tags/nested $(git rev-parse nested) refs/tags/nested $zero"
said "... and the hook names the inner tag" "tag $(git rev-parse attributed): its message was refused"
accepted "a clean tag of a clean tag goes through" \
  pp "refs/tags/nested-clean $(git rev-parse nested-clean) refs/tags/nested-clean $zero"
tagout="refs/tags/v1 $(git rev-parse v1) refs/tags/v1 $zero"
refused "a tag whose type can't be read is refused" pp_shim cat-file-type "$tagout"
said "... and the hook says so" "could not read the type"
refused "a tag that can't be read is refused" pp_shim cat-file-tag "$tagout"
said "... and the hook says so" "could not read tag"
refused "a tag whose object line isn't a hash is refused" pp_shim tag-object "$tagout"
said "... and the hook says so" "could not read what a tag points at"
refused "a tag whose message can't be cut from its header is refused" pp_tool sed-header "$tagout"
said "... and the hook says so" "could not read tag"
accepted "... while the same shim, failing nothing, lets the tag through" pp_shim none "$tagout"

new_repo
fixture_commit "first"
fixture_commit "second"
parent=$(git rev-parse HEAD~1)
rm -f ".git/objects/$(printf '%s' "$parent" | cut -c1-2)/$(printf '%s' "$parent" | cut -c3-)"
if git cat-file -e "$parent" 2>/dev/null; then
  skip "commits that can't be listed: the object could not be removed"
else
  refused "outgoing commits that can't be listed are refused" \
    pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $zero"
  said "... and the hook says so" "could not list the outgoing commits"
fi

new_repo
fixture_commit "first"
remote_has HEAD develop
must git switch -q -c feature/x
stage "private/notes.md"
fixture_commit "add my notes"
gone=$(git rev-parse HEAD)
must git update-ref refs/remotes/origin/gone "$gone"
refused "a stale tracking ref doesn't count as published" \
  pp "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... so the private file is found" "private/notes.md"
refused "a remote that can't be asked stops the push" \
  pp_to "$(winpath "$work/no-such-remote.git")" "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... and the hook says so" "could not ask the remote"
secret_url="https://someone:s3cr3t-token@example.invalid/datestamp.git"
refused "... and a password in the URL stays out of the output" \
  pp_shim_to ls-remote "$secret_url" "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... which still names the host" "example.invalid"
lacks "... but not the password" "s3cr3t-token"
refused "a URL that can't be resolved stops the push" \
  pp_shim get-url "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... and the hook says so" "could not work out which URL"
refused "... and its password stays out of the output" \
  pp_shim_to get-url "$secret_url" "refs/heads/feature/x $gone refs/heads/feature/x $zero"
lacks "... (checked)" "s3cr3t-token"

# What counts as published is what the repository ls-remote reaches says it has. A
# decoy that already has the private commit stands in for a wrong one here.
decoy=$(winpath "$work/decoy$n.git")
must git init -q --bare "$decoy"
must git update-ref refs/test/for-decoy "$gone"
must git -C "$decoy" fetch -q "$(pwd)" "+refs/test/for-decoy:refs/heads/feature/x"
must git update-ref -d refs/test/for-decoy
printf '#!/bin/sh\nexec git-upload-pack "%s"\n' "$decoy" >"$work/fake-upload-pack" ||
  { echo "setup failed: fake-upload-pack" >&2; exit 1; }
# control <name> <url> [NAME=value]: plain git ls-remote of <url>, from this
# repository, does list the decoy's commit.
control() {
  if [ "$(env ${3:-GIT_NO_SUCH_SETTING=1} git ls-remote -- "$2" 2>/dev/null | cut -f 1)" = "$gone" ]; then
    ok "(control) $1 does send git ls-remote to the decoy"
  else
    not_ok "(control) $1 does send git ls-remote to the decoy"
  fi
}

# The repository's own config can't change where ls-remote asks, or how.
must git config "url.$decoy.insteadOf" "$remote"
control "the repository's url.insteadOf rule" "$remote"
refused "a url.insteadOf rule in the repository's config doesn't change what counts as published" \
  pp "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... so the private file is found" "private/notes.md"
refused "... also when GIT_COMMON_DIR points at this repository" \
  pp_env "GIT_COMMON_DIR=$(winpath "$(pwd)/.git")" "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... so the private file is found" "private/notes.md"
refused "... or GIT_DIR does, as git --git-dir sets it" \
  pp_env "GIT_DIR=$(winpath "$(pwd)/.git")" "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... so the private file is found" "private/notes.md"
if [ "$(git config --get core.bare)" = false ]; then
  ok "... and this repository is left as it was"
else
  not_ok "... and this repository is left as it was"
fi
must git config --remove-section "url.$decoy"
must git config remote.mirror.url "$decoy"
control "a remote named like the URL" mirror
refused "a remote named like the URL git hands the hook isn't used" \
  pp_to mirror "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... so there is nothing to ask" "could not ask the remote"
must git config --remove-section remote.mirror
# An uploadpack in the repository's config for the name of the remote being
# pushed to. The hook asks by URL, so this guards against asking by name.
must git config remote.origin.uploadpack "sh $(winpath "$work/fake-upload-pack")"
control "the repository's uploadpack for origin" origin
refused "an uploadpack set for the remote's name isn't used" \
  pp "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... so the private file is found" "private/notes.md"
must git config --unset remote.origin.uploadpack
# The same in a section named after the URL the hook is handed. Git reads no
# remote section whose name starts with "/", so the URL is a file:// one, whose
# section git reads on every system.
case $remote in
  /*) furl="file://$remote" ;;
  *) furl="file:///$remote" ;;
esac
must git config "remote.$furl.url" "$furl"
must git config "remote.$furl.uploadpack" "sh $(winpath "$work/fake-upload-pack")"
control "the repository's uploadpack for a section named after the URL" "$furl"
refused "... nor one in a section named after the URL" \
  pp_to "$furl" "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... so the private file is found" "private/notes.md"
must git config --remove-section "remote.$furl"
ssh_url="ssh://example.invalid/datestamp.git"
printf '#!/bin/sh\ncase "$*" in *git-upload-pack*) exec git-upload-pack "%s" ;; esac\nexit 1\n' \
  "$decoy" >"$work/fake-ssh" || { echo "setup failed: fake-ssh" >&2; exit 1; }
printf '#!/bin/sh\nexit 1\n' >"$work/no-ssh" || { echo "setup failed: no-ssh" >&2; exit 1; }
must git config core.sshCommand "sh $(winpath "$work/fake-ssh")"
must git config ssh.variant simple
# The global config's ssh fails without touching the network.
must git config --global core.sshCommand "sh $(winpath "$work/no-ssh")"
must git config --global ssh.variant simple
control "the repository's core.sshCommand" "$ssh_url" GIT_ALLOW_PROTOCOL=file:ssh
refused "a core.sshCommand in the repository's config isn't used" \
  pp_env_to GIT_ALLOW_PROTOCOL=file:ssh "$ssh_url" "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... so the global config's ssh is asked, and fails" "could not ask the remote"
must git config --unset core.sshCommand
must git config --unset ssh.variant
must git config --global --unset core.sshCommand
must git config --global --unset ssh.variant

# The global config is the user's own, so where it sends ls-remote counts, but only
# when that gives back the URL git pushes to, and never through another uploadpack.
must git config --global "url.$decoy.insteadOf" "$remote"
refused "a url.insteadOf rule in the global config that sends ls-remote elsewhere is refused" \
  pp "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... and the hook says where it would have asked" "would reach"
must git config --global --remove-section "url.$decoy"
asked_secret="https://someone:s3cr3t-token@example.invalid/decoy.git"
must git config --global "url.$asked_secret.insteadOf" "$remote"
refused "... and the URL it would reach is printed without its password" \
  pp "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... (it is named)" "would reach https://example.invalid/decoy.git"
lacks "... (checked)" "s3cr3t-token"
must git config --global --remove-section "url.$asked_secret"
must git config --global "remote.$furl.url" "$furl"
must git config --global "remote.$furl.uploadpack" "sh $(winpath "$work/fake-upload-pack")"
control "the global config's uploadpack" "$furl"
refused "an uploadpack in the global config isn't used either" \
  pp_to "$furl" "refs/heads/feature/x $gone refs/heads/feature/x $zero"
said "... so the private file is found" "private/notes.md"
must git config --global --remove-section "remote.$furl"

# A tag pushed on its own brings the commits under it.
new_repo
fixture_commit "first"
remote_has HEAD develop
stage "private/notes.md"
fixture_commit "add my notes"
git tag -a -m "a release" rel HEAD || { echo "setup failed: tag" >&2; exit 1; }
refused "a tag on a local commit that adds private/ is refused" \
  pp "refs/tags/rel $(git rev-parse rel) refs/tags/rel $zero"
said "... and the path is named" "private/notes.md"

# GitHub advertises refs a clone never fetches (refs/pull/*), so commits the remote
# has and this clone doesn't are left out of the range, not refused.
new_repo
fixture_commit "first"
remote_has HEAD develop
must git init -q "$work/elsewhere$n"
git -C "$work/elsewhere$n" commit -q --no-verify --allow-empty -m "a commit only the remote has" </dev/null ||
  { echo "setup failed: elsewhere" >&2; exit 1; }
must git -C "$remote" fetch -q "$work/elsewhere$n" "+HEAD:refs/pull/1/head"
stage "docs/a.md"
fixture_commit "clean work"
accepted "a remote ref to a commit this clone doesn't have is skipped" \
  pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~1)"

# Names with control characters are refused in outgoing commits too.
for kind in DEL newline CR tab; do
  case $kind in
    DEL) name="docs/a${del}b.md" ;;
    newline) name=$nl_path ;;
    CR) name="deploy/.env$cr" ;;
    tab) name="deploy/.env$tab" ;;
  esac
  new_repo
  must git config core.protectNTFS false
  fixture_commit "first"
  remote_has HEAD develop
  stage_name "$name"
  fixture_commit "a name with a $kind in it"
  refused "an outgoing commit that adds a name with a $kind in it is refused" \
    pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $(git rev-parse HEAD~1)"
  said "... and the hook says why" "control character"
done

new_repo
stage "private/old.md"
fixture_commit "an old mistake the remote already has"
remote_has HEAD develop
stage "docs/new.md"
fixture_commit "new work"
old=$(git rev-parse HEAD~1)
new=$(git rev-parse HEAD)
accepted "commits the remote already has are not checked again" pp "refs/heads/develop $new refs/heads/develop $old"
refused "a failing cut can't hide what the remote has" \
  pp_tool cut "refs/heads/develop $new refs/heads/develop $old"
said "... and the hook says so" "could not read the remote's refs"
refused "nor can a failing sort" pp_tool sort "refs/heads/develop $new refs/heads/develop $old"
said "... and the hook says so" "could not read the remote's refs"
accepted "... while the same shims, failing nothing, let the push through" \
  pp_tool none "refs/heads/develop $new refs/heads/develop $old"
accepted "... also for a new branch on top of them" pp "refs/heads/feature/y $new refs/heads/feature/y $zero"
accepted "... also when the remote's commit isn't known here" \
  pp "refs/heads/develop $new refs/heads/develop 1111111111111111111111111111111111111111"

: >"$STUB_LOG"
: >"$STUB_ENV"
STUB_EXIT=0
accepted "with a clean gitleaks scan, the push goes through" pp_stub "refs/heads/develop $new refs/heads/develop $old"
exactly "gitleaks scans exactly the outgoing commits" \
  "$STUB_LOG" git "--log-opts=$new ^$old $diffopts" --redact --no-banner --verbose --ignore-gitleaks-allow
exactly "... at the top of the repository, with replace objects off" "$STUB_ENV" "top=$(git rev-parse --show-toplevel)" "prefix=" "no-replace=1" "config=unset" "config-toml=unset"
remote_has "$new" feature/z
: >"$STUB_LOG"
accepted "a new branch is scanned against everything the remote has" \
  pp_stub "refs/heads/feature/y $new refs/heads/feature/y $zero"
exactly "... which is what gitleaks is given" \
  "$STUB_LOG" git "--log-opts=$new ^$(printf '%s\n%s\n' "$new" "$old" | sort | paste -s -d ' ' - | sed 's/ / ^/') $diffopts" \
  --redact --no-banner --verbose --ignore-gitleaks-allow
must mkdir -p sub
: >"$STUB_ENV"
accepted "run from a subfolder, the push goes through" \
  sh -c 'cd sub && printf "%s\n" "$3" | env PATH="$1" sh "$2/pre-push" origin "$4"' \
  sh "$stub_path" "$hooks" "refs/heads/develop $new refs/heads/develop $old" "$remote"
exactly "... and gitleaks still runs at the top" "$STUB_ENV" "top=$(git rev-parse --show-toplevel)" "prefix=" "no-replace=1" "config=unset" "config-toml=unset"
STUB_EXIT=1
refused "a gitleaks finding stops the push" pp_stub "refs/heads/develop $new refs/heads/develop $old"
STUB_EXIT=2
refused "a gitleaks error stops the push" pp_stub "refs/heads/develop $new refs/heads/develop $old"
STUB_EXIT=0
if [ "$hide_ok" = yes ]; then
  accepted "with gitleaks missing, a clean push goes through" pp "refs/heads/develop $new refs/heads/develop $old"
  said "... with a warning that nothing was scanned" "gitleaks is not installed"
else
  skip "gitleaks missing: it can't be hidden from PATH here"
fi
refused "a failing paste can't leave gitleaks without its range" \
  pp_tool paste "refs/heads/develop $new refs/heads/develop $old"
said "... and the hook says so" "could not work out the outgoing commits"
# The stand-in reads its stdin, as a gitleaks that did would take the next ref line.
must git switch -q -c feature/bad "$new"
stage "private/bad.md"
fixture_commit "a private file on a second branch"
bad=$(git rev-parse HEAD)
must git switch -q main
refused "with gitleaks installed, a bad second ref in the same push is still checked" \
  pp_stub "refs/heads/develop $new refs/heads/develop $old" "refs/heads/feature/bad $bad refs/heads/feature/bad $zero"
said "... and its path is named" "private/bad.md"

# The scan stand-in runs the git command gitleaks runs, so these show what gitleaks
# reads whatever the repository's config or attributes say.
new_repo
printf 'token %s\n' "$STUB_MARKER" >old.txt || { echo "setup failed: old" >&2; exit 1; }
must git add old.txt
fixture_commit "a marker the remote already has"
remote_has HEAD develop
start=$(git rev-parse HEAD)
printf 'token %s\n' "$clean_text" >notes.txt || { echo "setup failed: notes" >&2; exit 1; }
must git add notes.txt
fixture_commit "add clean notes"
scan_accepted "(control) a clean outgoing commit passes the scan, though a commit the remote has holds the marker" \
  pp_scan "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"
new_repo
fixture_commit "first"
remote_has HEAD develop
start=$(git rev-parse HEAD)
printf 'token %s\n' "$STUB_MARKER" >notes.txt || { echo "setup failed: notes" >&2; exit 1; }
must git add notes.txt
fixture_commit "add notes"
out="refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"
scan_refused "(control) the scan stand-in finds the marker in an outgoing commit" pp_scan "$out"
must git config color.ui always
scan_refused "the scan still finds it when the repository's config turns color.ui on" pp_scan "$out"
must git config --unset color.ui
must git config color.diff always
scan_refused "... or color.diff" pp_scan "$out"
must git config --unset color.diff
printf 'notes.txt -diff\n' >.gitattributes || { echo "setup failed: attributes" >&2; exit 1; }
scan_refused "... or an attribute marks the file as binary" pp_scan "$out"
printf 'notes.txt diff=hide\n' >.gitattributes || { echo "setup failed: attributes" >&2; exit 1; }
must git config diff.hide.textconv true
scan_refused "... or a textconv driver rewrites it to nothing" pp_scan "$out"
must rm -f .gitattributes
must git config --remove-section diff.hide
must git switch -q -c side "$start"
stage "docs/side.md"
fixture_commit "side work"
must git switch -q main
must git reset -q --hard "$start"
git merge -q --no-ff --no-commit side </dev/null >"$work/out" 2>&1 ||
  { echo "setup failed: merge side" >&2; cat "$work/out" >&2; exit 1; }
printf 'token %s\n' "$STUB_MARKER" >merged.txt || { echo "setup failed: merged" >&2; exit 1; }
must git add merged.txt
fixture_commit "Merge side"
scan_refused "... or a merge commit adds it itself" \
  pp_scan "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"
for setting in "color.ui always" "log.showRoot false" "log.showSignature true" "log.decorate full" \
  "format.pretty oneline" "diff.noprefix true" "diff.mnemonicPrefix true" "diff.relative true" "diff.srcPrefix x/" "diff.dstPrefix y/" "core.commitGraph true"; do
  # shellcheck disable=SC2086
  must git config $setting
done
: >"$STUB_PINS"
accepted "(setup) the stand-in runs with all of them set" \
  pp_stub "refs/heads/develop $start refs/heads/develop $start"
exactly "gitleaks' own git gets pinned output settings, whatever the repository's config says" \
  "$STUB_PINS" color.ui=never color.diff=never log.showRoot=true log.showSignature=false \
  log.decorate=false format.pretty=medium diff.noprefix=false diff.mnemonicPrefix=false \
  diff.relative=false diff.srcPrefix=a/ diff.dstPrefix=b/ core.commitGraph=false
new_repo
printf 'token %s\n' "$STUB_MARKER" >notes.txt || { echo "setup failed: notes" >&2; exit 1; }
must git add notes.txt
fixture_commit "a first commit that adds the marker"
must git config log.showRoot false
scan_refused "... or log.showRoot hides a first commit's changes" \
  pp_scan "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $zero"
fi

if want pre-push-messages; then
echo "pre-push: messages and addresses, as stored and as git decodes them"
# A commit names the encoding its message and header are stored in, and git decodes
# them for %B, %ae and %ce. In UTF-7 a name, or the @ of an address, can be stored as
# +...-, so it shows only once decoded, and the raw bytes miss it. A repository whose
# i18n.logOutputEncoding is UTF-16 has git log encode the decoded text again, so
# that misses it too. The dates hold no +, which UTF-7 would read as the start of an
# encoded run.
utf7_claude="+AEMAbABhAHUAZABl-"
utf7_at="+AEA-"
# utf7_commit <committer address> [git commit options...]: a commit stored in UTF-7,
# hooks off.
utf7_commit() {
  committer=$1
  shift
  env GIT_AUTHOR_DATE="1700000000 -0500" GIT_COMMITTER_DATE="1700000000 -0500" \
    GIT_COMMITTER_EMAIL="$committer" git -c i18n.commitEncoding=UTF-7 commit -q --no-verify \
    --allow-empty "$@" </dev/null || { echo "setup failed: UTF-7 commit" >&2; exit 1; }
}
new_repo
fixture_commit "first"
start=$(git rev-parse HEAD)
remote_has "$start" develop
utf7_commit test@example.com -m "Add the hooks" -m "Co-Authored-By: $utf7_claude"
out="refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"
if [ "$(git log -1 --format=%b)" != "Co-Authored-By: Claude" ]; then
  skip "UTF-7: git here can't decode it, so these cases would show nothing"
else
  if git cat-file commit HEAD | grep -qi claude; then
    not_ok "(control) the stored message holds the name only in its UTF-7 form"
  else
    ok "(control) the stored message holds the name only in its UTF-7 form"
  fi
  refused "a trailer that shows only once git decodes the message is refused" pp "$out"
  said "... and the hook says why" "its message was refused"
  must git config i18n.logOutputEncoding UTF-16
  if git log -1 --format=%B | LC_ALL=C grep -a -qi claude; then
    not_ok "(control) with i18n.logOutputEncoding=UTF-16, git log no longer shows the name"
  else
    ok "(control) with i18n.logOutputEncoding=UTF-16, git log no longer shows the name"
  fi
  refused "... also when i18n.logOutputEncoding would re-encode it" pp "$out"
  must git config --unset i18n.logOutputEncoding

  must git reset -q --hard "$start"
  utf7_commit test@example.com --author="Helper <helper${utf7_at}anthropic.com>" -m "work"
  out="refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"
  if [ "$(git log -1 --format=%ae)" = helper@anthropic.com ] &&
    ! git cat-file commit HEAD | grep -qi '@anthropic'; then
    ok "(control) the author's address shows only once git decodes it"
  else
    not_ok "(control) the author's address shows only once git decodes it"
  fi
  refused "an author address that shows only once git decodes it is refused" pp "$out"
  said "... and the hook says why" "address at anthropic.com"
  printf 'Someone <someone@example.com> <helper@anthropic.com>\n' >.mailmap ||
    { echo "setup failed: mailmap" >&2; exit 1; }
  must git config log.mailmap true
  if [ "$(git log -1 --format=%aE)" = someone@example.com ]; then
    ok "(control) a .mailmap gives that address another one"
  else
    not_ok "(control) a .mailmap gives that address another one"
  fi
  refused "... also when a .mailmap gives it another address" pp "$out"
  must rm -f .mailmap
  must git config --unset log.mailmap
  must git config i18n.logOutputEncoding UTF-16
  if git log -1 --format=%ae | LC_ALL=C grep -a -qi anthropic; then
    not_ok "(control) with i18n.logOutputEncoding=UTF-16, git log no longer shows the address"
  else
    ok "(control) with i18n.logOutputEncoding=UTF-16, git log no longer shows the address"
  fi
  refused "... also when i18n.logOutputEncoding would re-encode it" pp "$out"
  must git config --unset i18n.logOutputEncoding

  must git reset -q --hard "$start"
  utf7_commit "bot${utf7_at}anthropic.com" -m "work"
  refused "a committer address that shows only once git decodes it is refused" \
    pp "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"
  said "... and the hook says why" "address at anthropic.com"
fi

# An author or committer line with no <> around the address: git reads no address
# from it, so %ae and %ce come back empty and only the raw header line shows it.
must git reset -q --hard "$start"
tree=$(git rev-parse "$start^{tree}")
for who in author committer; do
  case $who in
    author) idents="author helper@anthropic.com 1700000000 -0500
committer Test User <test@example.com> 1700000000 -0500" ;;
    committer) idents="author Test User <test@example.com> 1700000000 -0500
committer bot@anthropic.com 1700000000 -0500" ;;
  esac
  odd=$(printf 'tree %s\nparent %s\n%s\n\nwork\n' "$tree" "$start" "$idents" |
    git hash-object -t commit --literally -w --stdin) ||
    { echo "setup failed: a commit with an odd $who line" >&2; exit 1; }
  if git log -1 --format=%ae%n%ce "$odd" | grep -qi anthropic; then
    not_ok "(control) git reads no address from that $who line"
  else
    ok "(control) git reads no address from that $who line"
  fi
  refused "a commit whose $who line git can't read is still checked, as it is stored" \
    pp "refs/heads/develop $odd refs/heads/develop $start"
  said "... and the hook says why" "address at anthropic.com"
done

fixture_commit "clean work"
out="refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"
refused "a commit whose stored author and committer lines can't be read is refused" \
  pp_tool sed-idents "$out"
said "... and the hook says so" "could not read the author and committer of commit"
accepted "... while the same shim, failing nothing, lets the push through" pp_tool none "$out"
fi

if want pre-push-release; then
echo "pre-push: the first release"
new_repo
printf '# datestamp\n' >README.md
must git add README.md
fixture_commit "Initial commit"
init=$(git rev-parse HEAD)
remote_has "$init" main
remote_has "$init" develop
must git switch -q -c develop
must mkdir -p .githooks docs
: >.githooks/signed-baseline
printf '# Variable NAMES only\n' >.env.example
printf 'plan\n' >docs/PLAN.md
must git add .githooks .env.example docs
fixture_commit "Add the scaffold"
must git switch -q main
git merge -q --no-ff -m "Merge branch 'develop'" develop </dev/null ||
  { echo "setup failed: release merge" >&2; exit 1; }
accepted "scaffold on develop, unsigned merge to main, empty baseline: the push goes through" \
  pp "refs/heads/main $(git rev-parse main) refs/heads/main $init" \
  "refs/heads/develop $(git rev-parse develop) refs/heads/develop $init"
said "... with a warning that the baseline is empty" "signed-baseline is empty"
if [ "$hide_ok" = yes ]; then
  said "... and one that gitleaks is missing" "gitleaks is not installed"
fi
fi

if want real-gitleaks; then
echo "the real gitleaks, where it is installed"
# The stand-in shows what git prints for gitleaks. These check that the real one,
# run by the hooks, finds a secret in it. The key is a GitHub token shape built at
# run time, so this file never holds one.
if [ -z "$real" ]; then
  skip "the real gitleaks: it is not installed here"
else
  real_path="$(dirname -- "$real"):$nogl_path"
  key="ghp_$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 36)"
  [ ${#key} -eq 40 ] || { echo "setup failed: build the key" >&2; exit 1; }
  pc_real() { env PATH="$real_path" sh "$hooks/pre-commit"; }
  pp_real() {
    printf '%s\n' "$@" | env PATH="$real_path" sh "$hooks/pre-push" origin "$remote"
  }
  # unprinted <name>: the last command run did not print the key (the hooks pass
  # --redact).
  unprinted() {
    if grep -qF -- "$key" "$work/out"; then not_ok "$1"; else ok "$1"; fi
  }

  new_repo
  stage "docs/clean.md"
  accepted "(control) a clean staged change passes the real scan" pc_real
  lacks "... which ran" "gitleaks is not installed"
  printf 'token = "%s"\n' "$key" >config.txt || { echo "setup failed: key file" >&2; exit 1; }
  must git add config.txt
  refused "pre-commit: the real gitleaks finds a staged key" pc_real
  said "... and the hook says so" "gitleaks reported a possible secret"
  unprinted "... without printing the key"

  new_repo
  fixture_commit "first"
  remote_has HEAD develop
  start=$(git rev-parse HEAD)
  stage "docs/clean.md"
  fixture_commit "clean work"
  accepted "(control) a clean outgoing commit passes the real scan" \
    pp_real "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"
  lacks "... which ran" "gitleaks is not installed"
  printf 'token = "%s"\n' "$key" >config.txt || { echo "setup failed: key file" >&2; exit 1; }
  must git add config.txt
  fixture_commit "add a config"
  out="refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"
  refused "pre-push: the real gitleaks finds a key in an outgoing commit" pp_real "$out"
  said "... and the hook says so" "gitleaks reported a possible secret"
  unprinted "... without printing the key"
  must git config color.ui always
  must git config diff.noprefix true
  refused "... also when the repository's config colors the diff and drops its prefixes" pp_real "$out"
  must git config --unset color.ui
  must git config --unset diff.noprefix
  printf 'config.txt -diff\n' >.gitattributes || { echo "setup failed: attributes" >&2; exit 1; }
  must git add .gitattributes
  fixture_commit "mark the config as binary"
  refused "... also when an attribute marks the file as binary" \
    pp_real "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"

  new_repo
  fixture_commit "first"
  remote_has HEAD develop
  start=$(git rev-parse HEAD)
  must git switch -q -c side
  stage "docs/side.md"
  fixture_commit "side work"
  must git switch -q main
  git merge -q --no-ff --no-commit side </dev/null >"$work/out" 2>&1 ||
    { echo "setup failed: merge side" >&2; cat "$work/out" >&2; exit 1; }
  printf 'token = "%s"\n' "$key" >merged.txt || { echo "setup failed: key file" >&2; exit 1; }
  must git add merged.txt
  fixture_commit "Merge side"
  refused "... also when a merge commit adds the key itself" \
    pp_real "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"

  # A gitleaks:allow comment on the line doesn't hide the key: each repository
  # holds only the marked key, so nothing else can be what is found.
  new_repo
  printf 'token = "%s" # gitleaks:allow\n' "$key" >config.txt || { echo "setup failed: key file" >&2; exit 1; }
  must git add config.txt
  refused "pre-commit: the real gitleaks finds a key on a line marked gitleaks:allow" pc_real
  said "... and the hook says so" "gitleaks reported a possible secret"
  new_repo
  fixture_commit "first"
  remote_has HEAD develop
  start=$(git rev-parse HEAD)
  printf 'token = "%s" # gitleaks:allow\n' "$key" >config.txt || { echo "setup failed: key file" >&2; exit 1; }
  must git add config.txt
  fixture_commit "add a config"
  refused "pre-push: the real gitleaks finds a key on a line marked gitleaks:allow" \
    pp_real "refs/heads/develop $(git rev-parse HEAD) refs/heads/develop $start"
  said "... and the hook says so" "gitleaks reported a possible secret"
fi
fi

echo
echo "$passed passed, $failed failed, $skipped skipped"
if [ $((passed + failed + skipped)) -eq 0 ]; then
  echo "no tests ran: check the section names" >&2
  exit 1
fi
[ "$failed" -eq 0 ]
