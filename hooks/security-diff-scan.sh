#!/usr/bin/env bash
# Read-only deterministic security surface scan over changed files only.
# Runs at 0 LLM tokens so the Verifier (or pre-release-audit) knows immediately
# whether to load the security-review skill and which files/lines to inspect.
# Works with ripgrep (rg) or falls back automatically to POSIX grep -nE.
#
# Usage:
#   bash "$HOME/.claude/hooks/pipeline/security-diff-scan.sh"                # diff vs HEAD + untracked
#   bash "$HOME/.claude/hooks/pipeline/security-diff-scan.sh" origin/main..HEAD
set -euo pipefail

BASE="${1:-HEAD}"

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "SECURITY_DIFF_SCAN: SKIPPED (not a git repo)"
  exit 0
fi

USE_RG=0
if command -v rg >/dev/null 2>&1; then
  USE_RG=1
fi

# Collect existing changed files (plus untracked when scanning working tree vs HEAD),
# skipping pipeline/build/vendor/markdown/binary noise.
FILES=()
while IFS= read -r f; do
  [ -n "$f" ] || continue
  [ -f "$f" ] || continue
  case "$f" in
    .pipeline/*|*/.pipeline/*|node_modules/*|*/node_modules/*|dist/*|*/dist/*|.next/*|*/.next/*|build/*|*/build/*|coverage/*|*/coverage/*|*.lock|pnpm-lock.yaml|package-lock.json|yarn.lock|*.md|*.png|*.jpg|*.jpeg|*.webp|*.gif|*.ico|*.pdf|*.svg|*.map|*.min.js)
      continue ;;
  esac
  FILES+=("$f")
done < <(
  {
    git diff --name-only "$BASE" 2>/dev/null || true
    if [ "$#" -eq 0 ]; then
      git ls-files --others --exclude-standard 2>/dev/null || true
    fi
  } | sort -u
)

if [ "${#FILES[@]}" -eq 0 ]; then
  echo "SECURITY_DIFF_SCAN: CLEAN (0 changed files)"
  exit 0
fi

OUT_FILE=$(mktemp)
trap 'rm -f "$OUT_FILE"' EXIT
TOTAL_HITS=0

append_matches() {
  local label="$1"
  local matches="$2"
  [ -n "$matches" ] || return 0
  local count
  count=$(printf '%s\n' "$matches" | wc -l | tr -d ' ')
  TOTAL_HITS=$((TOTAL_HITS + count))
  {
    printf '\n### %s (%s)\n' "$label" "$count"
    printf '%s\n' "$matches" | head -n 20
    if [ "$count" -gt 20 ]; then
      printf '... +%d more\n' $((count - 20))
    fi
  } >> "$OUT_FILE"
}

scan_cat() {
  local label="$1"
  local pattern="$2"
  local matches=""
  if [ "$USE_RG" -eq 1 ]; then
    matches=$(rg --no-heading --line-number --with-filename --color never --regexp "$pattern" -- "${FILES[@]}" 2>/dev/null || true)
  else
    matches=$(grep -nHE -- "$pattern" "${FILES[@]}" 2>/dev/null || true)
  fi
  append_matches "$label" "$matches"
}

# Sensitive manifests / infra / CI files touched directly
SENSITIVE_FILES=()
for f in "${FILES[@]}"; do
  case "$f" in
    package.json|*/package.json|Dockerfile|Dockerfile.*|*/Dockerfile|*/Dockerfile.*|docker-compose*.yml|docker-compose*.yaml|.github/workflows/*.yml|.github/workflows/*.yaml|nginx*.conf|*/nginx*.conf|prisma/schema.prisma|*/prisma/schema.prisma|firestore.rules|storage.rules)
      SENSITIVE_FILES+=("$f") ;;
  esac
done

if [ "${#SENSITIVE_FILES[@]}" -gt 0 ]; then
  TOTAL_HITS=$((TOTAL_HITS + ${#SENSITIVE_FILES[@]}))
  {
    printf '\n### Sensitive manifests / schema / infra / CI (%d)\n' "${#SENSITIVE_FILES[@]}"
    printf '%s\n' "${SENSITIVE_FILES[@]}"
  } >> "$OUT_FILE"
fi

# Code-level security surface patterns (POSIX ERE compatible with both rg and BSD/GNU grep -E)
scan_cat "Raw SQL / Query construction" \
  '(\$queryRaw|\$executeRaw|queryRawUnsafe|executeRawUnsafe|raw_sql|rawSql|(SELECT|INSERT|UPDATE|DELETE)[[:space:]]+[^"'\'']*\$\{)'

scan_cat "Process / Dynamic code execution" \
  '(child_process|(^|[^[:alnum:]_])(execSync|execFile|spawn|eval)[[:space:]]*\(|new Function[[:space:]]*\(|vm\.runIn|shell[[:space:]]*:[[:space:]]*true)'

scan_cat "Auth / Guards / Multi-tenancy" \
  '(@Public[[:space:]]*\(|@UseGuards|canActivate|overrideGuard|verifyIdToken|createCustomToken|setCustomUserClaims|Authorization|Bearer([[:space:]]|$)|isAdmin|tenantId|organizationId|workspaceId)'

scan_cat "XSS / Redirects / SSRF / Network" \
  '(dangerouslySetInnerHTML|innerHTML|outerHTML|document\.write|res\.redirect\(|NextResponse\.redirect|169\.254\.169\.254|metadata\.google|(^|[^[:alnum:]_])fetch[[:space:]]*\([^"'\'']|axios\.(get|post|put|patch|delete|request)[[:space:]]*\([^"'\''])'

scan_cat "Filesystem / Path / Uploads / Archives" \
  '(path\.(join|resolve)[[:space:]]*\(|\.\./|createWriteStream|writeFileSync|unlinkSync|rmSync|multer|multipart|unzip|extract\()'

scan_cat "Secrets / Sensitive logs / Weak crypto / TLS" \
  '(PRIVATE KEY|serviceAccount|NEXT_PUBLIC_[A-Z0-9_]*(SECRET|PRIVATE|TOKEN)|console\.(log|info|warn|error)[[:space:]]*\([^)]*(password|senha|secret|token|authorization|bearer)|logger\.[[:alnum:]_]+[[:space:]]*\([^)]*(password|senha|secret|token|authorization|bearer)|rejectUnauthorized[[:space:]]*:[[:space:]]*false|createHash[[:space:]]*\([[:space:]]*['"'"'"](md5|sha1)['"'"'"])'

scan_cat "Supply chain / CI / Lifecycle hooks" \
  '("preinstall"|"postinstall"|"prepare"|pull_request_target|permissions:[[:space:]]*write-all|curl[[:space:]]+[^|]*\|[[:space:]]*(sh|bash))'

# Unicode bidi controls (trojan-source) via python3
if command -v python3 >/dev/null 2>&1; then
  BIDI_MATCHES=$(python3 - "${FILES[@]}" <<'PY' 2>/dev/null || true
import sys
BIDI = set(range(0x202A, 0x202F)) | set(range(0x2066, 0x206A))
for path in sys.argv[1:]:
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as fh:
            for lineno, line in enumerate(fh, 1):
                if any(ord(ch) in BIDI for ch in line):
                    print(f"{path}:{lineno}: Unicode bidi control character")
    except OSError:
        pass
PY
)
  append_matches "Unicode bidi controls" "$BIDI_MATCHES"
fi

if [ "$TOTAL_HITS" -eq 0 ]; then
  echo "SECURITY_DIFF_SCAN: CLEAN (0 hits across ${#FILES[@]} changed files)"
else
  echo "SECURITY_DIFF_SCAN: HITS (${TOTAL_HITS} candidates across ${#FILES[@]} changed files)"
  cat "$OUT_FILE"
fi
