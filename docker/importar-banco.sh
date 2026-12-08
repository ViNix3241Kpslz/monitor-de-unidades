#!/usr/bin/env bash
set -euo pipefail

# Copia o banco atual para o volume Docker antes da primeira subida.
# Uso: ./docker/importar-banco.sh [banco.db] [volume]

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB="${1:-$ROOT/servidor/banco.db}"
VOLUME="${2:-monitor-unidades_monitor-data}"
IMAGE="${3:-alpine:3.20}"

command -v docker >/dev/null 2>&1 || {
  echo "Docker nao encontrado. Instale o Docker Engine/Desktop primeiro." >&2
  exit 1
}
[ -f "$DB" ] || { echo "Banco nao encontrado: $DB" >&2; exit 1; }
[ ! -f "${DB}-wal" ] || {
  echo "Existe ${DB}-wal. Pare o servidor local e faca checkpoint antes de copiar." >&2
  exit 1
}

cd "$ROOT"
echo "Parando o container (se existir)..."
docker compose stop monitor >/dev/null 2>&1 || true

echo "Garantindo o volume $VOLUME..."
docker volume create "$VOLUME" >/dev/null

echo "Copiando $(basename "$DB") para o volume..."
docker run --rm \
  --mount "type=bind,source=$(dirname "$DB"),target=/backup,readonly" \
  --mount "type=volume,source=$VOLUME,target=/data" \
  "$IMAGE" sh -c "cp '/backup/$(basename "$DB")' /data/banco.db && rm -f /data/banco.db-wal /data/banco.db-shm && chown 1000:1000 /data /data/banco.db && chmod 0775 /data && chmod 0644 /data/banco.db"

echo "Banco copiado. Agora rode: docker compose up -d"
