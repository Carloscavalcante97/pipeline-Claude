#!/usr/bin/env bash
# Instala ou atualiza a pipeline e o CLI do SINAPSE a partir deste clone.
# Idempotente: é o único jeito de instalar, para todas as máquinas ficarem iguais.
# Uso: ./instalar.sh   (atualizar: git pull --ff-only && ./instalar.sh)
set -euo pipefail

REPO="$(cd "$(dirname "$0")" && pwd)"
CLAUDE="$HOME/.claude"
SINAPSE="$HOME/.sinapse"
BIN="$HOME/.local/bin"

command -v node >/dev/null || { echo "Falta o Node 22 ou mais novo." >&2; exit 1; }
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] || { echo "Node $(node -v): precisa do 22 ou mais novo." >&2; exit 1; }

# 1. Pipeline: comando, agentes e hooks; preserva symlinks do jfy quando já apontam para este clone.
chmod +x "$REPO"/hooks/*.sh
mkdir -p "$CLAUDE/commands" "$CLAUDE/agents" "$CLAUDE/hooks/pipeline"
usa_links=0
[ -L "$CLAUDE/commands/pipeline.md" ] && usa_links=1
copiar() {
  if [ "$usa_links" -eq 1 ]; then
    ln -sfn "$1" "$2"
  else
    rm -f "$2"
    cp "$1" "$2"
  fi
}
copiar "$REPO/pipeline.md" "$CLAUDE/commands/pipeline.md"
for f in "$REPO"/agents/*.md; do copiar "$f" "$CLAUDE/agents/$(basename "$f")"; done
for f in "$REPO"/hooks/*.sh; do copiar "$f" "$CLAUDE/hooks/pipeline/$(basename "$f")"; done
rm -f "$CLAUDE"/agents/{coder,tester,simplifier,reviewer}.md "$CLAUDE/commands/pipeline-v2.md"

# 2. CLI sinapse com as versões fixas do package-lock.
(cd "$REPO/sinapse" && npm ci --silent --no-audit --no-fund)
chmod +x "$REPO/sinapse/sinapse.mjs"
mkdir -p "$BIN"
ln -sfn "$REPO/sinapse/sinapse.mjs" "$BIN/sinapse"
case ":$PATH:" in
  *":$BIN:"*) ;;
  *) echo "Aviso: $BIN não está no PATH. Acrescente ao ~/.zshrc: export PATH=\"\$HOME/.local/bin:\$PATH\"" ;;
esac

# 3. ~/.sinapse: o .env nasce em branco (URL, chave e credenciais chegam por mensagem privada).
mkdir -p "$SINAPSE"
[ -f "$SINAPSE/.env" ] || printf 'SUPABASE_URL=\nSUPABASE_PUBLISHABLE_KEY=\nSINAPSE_EMAIL=\nSINAPSE_SENHA=\n' > "$SINAPSE/.env"
chmod 700 "$SINAPSE"
find "$SINAPSE" -maxdepth 1 -type f -exec chmod 600 {} +

# 4. Guia do SINAPSE no ~/.claude/CLAUDE.md, trocando o bloco antigo.
node - "$CLAUDE/CLAUDE.md" "$REPO/sinapse/CLAUDE.md" <<'JS'
const fs = require('fs');
const [destino, origem] = process.argv.slice(2);
const atual = fs.existsSync(destino) ? fs.readFileSync(destino, 'utf8') : '';
const bloco = `<!-- sinapse:inicio -->\n${fs.readFileSync(origem, 'utf8').trim()}\n<!-- sinapse:fim -->\n`;
const resto = atual.replace(/\n*<!-- sinapse:inicio -->[\s\S]*?<!-- sinapse:fim -->\n?/, '\n').trim();
fs.writeFileSync(destino, (resto ? `${resto}\n\n` : '') + bloco);
JS

# 5. Conferência: instalado = repo, e o filtro de privacidade passa.
diff -q "$REPO/pipeline.md" "$CLAUDE/commands/pipeline.md"
for f in "$REPO"/agents/*.md; do diff -q "$f" "$CLAUDE/agents/$(basename "$f")"; done
for f in "$REPO"/hooks/*.sh; do diff -q "$f" "$CLAUDE/hooks/pipeline/$(basename "$f")"; done
grep -qF "$(head -1 "$REPO/sinapse/CLAUDE.md")" "$CLAUDE/CLAUDE.md"
"$BIN/sinapse" --autoteste

# 6. Onde está o clone e qual commit foi instalado (a /pipeline avisa quando ficar atrás da main).
printf 'clone=%s\ncommit=%s\n' "$REPO" "$(git -C "$REPO" rev-parse HEAD)" > "$SINAPSE/instalacao"
chmod 600 "$SINAPSE/instalacao"
echo "Instalado: $(git -C "$REPO" rev-parse --short HEAD). Reinicie o Claude Code para carregar comando e agentes."
