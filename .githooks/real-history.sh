# real-history.sh: sourced by pre-commit and pre-push, after they cd to the top
# of the working tree.
#
# git can be set up to show a different history from the one it writes:
#   - a replace ref swaps one object for another whenever git reads it, but a
#     commit or a push writes the real one;
#   - a graft file gives a commit different parents, which can hide a commit
#     from the range the hooks check;
#   - a commit-graph file caches each commit's parents, and git trusts it over
#     the commits themselves, so one written to lie can hide a commit too.
# GIT_NO_REPLACE_OBJECTS turns replacing off for every git command the hook runs,
# gitleaks' own included. real_history then refuses a repository that has replace
# refs or grafts at all, so nothing relies on that alone, and turns the
# commit-graph off with core.commitGraph=false in the environment.
#
# It also defines run_gitleaks, which both hooks use to run the secret scan.

GIT_NO_REPLACE_OBJECTS=1
export GIT_NO_REPLACE_OBJECTS

# run_gitleaks <arguments...>: gitleaks with git's output settings pinned. gitleaks
# reads what git diff or git log -p prints, so config that colors that output,
# drops or changes the a/ b/ prefixes, changes the log format, hides a first
# commit's diff, or reads parents from a commit-graph would hide a change from it.
# Config in the environment overrides every config file; only an explicit git -c
# from whoever runs git beats it. --ignore-gitleaks-allow makes gitleaks report a
# secret even on a line that says gitleaks:allow, which a change could add.
run_gitleaks() {
  env GIT_CONFIG_COUNT=12 \
    GIT_CONFIG_KEY_0=color.ui GIT_CONFIG_VALUE_0=never \
    GIT_CONFIG_KEY_1=color.diff GIT_CONFIG_VALUE_1=never \
    GIT_CONFIG_KEY_2=log.showRoot GIT_CONFIG_VALUE_2=true \
    GIT_CONFIG_KEY_3=log.showSignature GIT_CONFIG_VALUE_3=false \
    GIT_CONFIG_KEY_4=log.decorate GIT_CONFIG_VALUE_4=false \
    GIT_CONFIG_KEY_5=format.pretty GIT_CONFIG_VALUE_5=medium \
    GIT_CONFIG_KEY_6=diff.noprefix GIT_CONFIG_VALUE_6=false \
    GIT_CONFIG_KEY_7=diff.mnemonicPrefix GIT_CONFIG_VALUE_7=false \
    GIT_CONFIG_KEY_8=diff.relative GIT_CONFIG_VALUE_8=false \
    GIT_CONFIG_KEY_9=diff.srcPrefix GIT_CONFIG_VALUE_9=a/ \
    GIT_CONFIG_KEY_10=diff.dstPrefix GIT_CONFIG_VALUE_10=b/ \
    GIT_CONFIG_KEY_11=core.commitGraph GIT_CONFIG_VALUE_11=false \
    gitleaks "$@" --ignore-gitleaks-allow
}

# real_history <hook name>: prints why and returns 1 when this repository can
# show the hooks a different history from the one git writes. First it adds
# core.commitGraph=false to the config in the environment, after any settings
# already there, so every git command the hook runs reads the commits themselves.
real_history() {
  count=${GIT_CONFIG_COUNT:-0}
  case $count in
    0 | [1-9] | [1-9][0-9] | [1-9][0-9][0-9]) ;;
    *)
      echo "$1: GIT_CONFIG_COUNT ($GIT_CONFIG_COUNT) is not a plain number below 1000, so the hook can't add its own git settings after it. Unset it or write it plainly." >&2
      return 1
      ;;
  esac
  # $count is digits only, so eval only ever names GIT_CONFIG_KEY_<digits>.
  eval "GIT_CONFIG_KEY_$count=core.commitGraph GIT_CONFIG_VALUE_$count=false"
  export "GIT_CONFIG_KEY_$count" "GIT_CONFIG_VALUE_$count"
  GIT_CONFIG_COUNT=$((count + 1))
  export GIT_CONFIG_COUNT
  if [ -n "${GIT_REPLACE_REF_BASE+set}" ]; then
    echo "$1: GIT_REPLACE_REF_BASE is set, which moves git's replace refs. Unset it and try again." >&2
    return 1
  fi
  if [ -n "${GIT_GRAFT_FILE+set}" ]; then
    echo "$1: GIT_GRAFT_FILE is set, which can give commits different parents. Unset it and try again." >&2
    return 1
  fi
  if ! replaced=$(git for-each-ref --count=1 --format='%(refname)' refs/replace/); then
    echo "$1: could not list refs/replace/." >&2
    return 1
  fi
  if [ -n "$replaced" ]; then
    echo "$1: this repository has replace refs under refs/replace/, which can make git show the hooks a different object from the one it writes. List them with 'git replace -l' and remove each with 'git replace -d <object>'." >&2
    return 1
  fi
  if ! grafts=$(git rev-parse --git-path info/grafts); then
    echo "$1: could not find the repository's graft file." >&2
    return 1
  fi
  if [ -e "$grafts" ]; then
    echo "$1: this repository has a graft file ($grafts), which can give commits different parents and hide one from the checks. Remove it." >&2
    return 1
  fi
  return 0
}
