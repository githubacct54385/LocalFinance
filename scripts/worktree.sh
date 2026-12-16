#!/usr/bin/env bash
# Work on several GitHub issues at once, one git worktree per issue. No dependencies.
#
#   scripts/worktree.sh new <issue> [slug]   create ../<repo>-worktrees/issue-<n> on branch issue-<n>[-slug] from origin/main
#   scripts/worktree.sh list                 show all worktrees
#   scripts/worktree.sh serve <issue>        run the dev server for that worktree on port 8000+<issue>
#   scripts/worktree.sh remove <issue>       remove the worktree (refuses if it has uncommitted changes)
#
# Set WORKTREE_BASE to put worktrees somewhere else, and BASE_BRANCH to branch from something other than main.
set -euo pipefail

root=$(git rev-parse --show-toplevel)
base_dir=${WORKTREE_BASE:-"$(dirname "$root")/$(basename "$root")-worktrees"}
base_branch=${BASE_BRANCH:-main}

usage() { sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-1}"; }

issue_arg() {
  [[ "${1:-}" =~ ^[0-9]+$ ]] || { echo "Issue number required, e.g. 7" >&2; usage; }
}

# The folder is found by issue number, so a slug on the branch name does not matter.
dir_for() { echo "$base_dir/issue-$1"; }

cmd=${1:-}; shift || true
case "$cmd" in
  new)
    issue_arg "${1:-}"; n=$1; slug=${2:-}
    dir=$(dir_for "$n")
    branch="issue-$n${slug:+-$slug}"
    [[ ! -e "$dir" ]] || { echo "Already exists: $dir" >&2; exit 1; }
    git fetch origin "$base_branch" --quiet
    mkdir -p "$base_dir"
    if git show-ref --verify --quiet "refs/heads/$branch"; then
      git worktree add "$dir" "$branch"
    else
      git worktree add --no-track -b "$branch" "$dir" "origin/$base_branch"
    fi
    echo
    echo "Ready: $dir  (branch $branch)"
    echo "  cd \"$dir\" && npm test"
    echo "  scripts/worktree.sh serve $n     # http://localhost:$((8000 + n))"
    ;;
  list)
    git worktree list
    ;;
  serve)
    issue_arg "${1:-}"; n=$1; dir=$(dir_for "$n")
    [[ -d "$dir" ]] || { echo "No worktree for issue $n. Run: scripts/worktree.sh new $n" >&2; exit 1; }
    cd "$dir" && exec python3 scripts/dev-server.py "$((8000 + n))"
    ;;
  remove)
    issue_arg "${1:-}"; n=$1; dir=$(dir_for "$n")
    [[ -d "$dir" ]] || { echo "No worktree for issue $n" >&2; exit 1; }
    branch=$(git -C "$dir" rev-parse --abbrev-ref HEAD)
    git worktree remove "$dir"   # refuses if there are uncommitted changes
    # -d only deletes a fully merged branch; unmerged work is kept.
    git branch -d "$branch" || echo "Kept branch $branch (not merged). Delete with: git branch -D $branch"
    ;;
  -h|--help|help) usage 0 ;;
  *) usage ;;
esac
