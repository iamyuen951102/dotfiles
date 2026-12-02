#!/usr/bin/env bash
# Apply the local patches in this folder to installed pi git extensions.
# Idempotent - safe to re-run after every pi upgrade:
#   already applied -> skipped (reverse dry-run succeeds)
#   applies cleanly -> applied
#   conflict        -> warned, nothing modified, exit code 1
#
# Extension repos live under ${PI_GIT_ROOT:-~/.pi/agent/git}/<host>/<owner>/<repo>.
# Patch file names are matched by repo prefix, e.g.
#   pi-interactive-subagents-<topic>.patch -> github.com/HazAT/pi-interactive-subagents
#
# Usage: ./apply-patches.sh [--dry-run]
set -uo pipefail

DRY_RUN=0
GIT_ROOT="${PI_GIT_ROOT:-$HOME/.pi/agent/git}"
PATCH_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

while [ $# -gt 0 ]; do
    case "$1" in
        --dry-run) DRY_RUN=1 ;;
        -h|--help) sed -n '2,16p' "${BASH_SOURCE[0]}"; exit 0 ;;
        *) echo "unknown argument: $1" >&2; exit 1 ;;
    esac
    shift
done

declare -A TARGETS=(
    [pi-interactive-subagents]="github.com/HazAT/pi-interactive-subagents"
)

# $1 = patch basename; prints the target repo path (empty when unmapped)
resolve_target() {
    local name="$1" best="" key
    for key in "${!TARGETS[@]}"; do
        case "$name" in
            "$key"-*) ;;
            *) continue ;;
        esac
        if [ "${#key}" -gt "${#best}" ]; then best="$key"; fi
    done
    [ -n "$best" ] && printf '%s\n' "$GIT_ROOT/${TARGETS[$best]}"
    return 0
}

echo "==> pi extension patches ($PATCH_DIR)"

shopt -s nullglob
patches=("$PATCH_DIR"/*.patch)
if [ ${#patches[@]} -eq 0 ]; then
    echo '  no patches found'
    exit 0
fi

failed=0
for patch in "${patches[@]}"; do
    name="$(basename "$patch")"
    base="${name%.patch}"
    repo="$(resolve_target "$base")"

    if [ -z "$repo" ]; then
        echo "  no mapping  $name" >&2
        continue
    fi

    if [ ! -d "$repo/.git" ]; then
        echo "  missing repo $repo" >&2
        echo "               $name skipped - run pi once so it clones the extension, then re-run" >&2
        continue
    fi

    if git -C "$repo" apply --check -R "$patch" >/dev/null 2>&1; then
        echo "  ok        already applied  $name"
        continue
    fi

    if ! git -C "$repo" apply --check "$patch" >/dev/null 2>&1; then
        echo "  CONFLICT  $name (upstream changed; re-apply by hand)" >&2
        failed=$((failed + 1))
        continue
    fi

    if [ "$DRY_RUN" -eq 1 ]; then
        echo "  dry-run   would apply      $name"
        continue
    fi

    if git -C "$repo" apply "$patch"; then
        echo "  applied   $name"
    else
        echo "  FAILED    $name" >&2
        failed=$((failed + 1))
    fi
done

if [ "$failed" -gt 0 ]; then
    echo '  restart pi to load the patched extension.' >&2
    exit 1
fi

echo '  done - restart pi if anything was applied.'
exit 0
