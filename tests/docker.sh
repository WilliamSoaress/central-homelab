#!/usr/bin/env bash
# Prova da imagem e dos comandos do README, com senha e serviços fictícios.
# Usa um projeto próprio: não toca no contêiner nem no volume de quem já usa o app.
set -euo pipefail
cd "$(dirname "$0")/.."

export PORT=3100 ALERT_WEBHOOK_URL=
export COMPOSE_PROJECT_NAME=central-homelab-teste COMPOSE_DISABLE_ENV_FILE=1
URL="http://127.0.0.1:$PORT"
PASSWORD="senha ficticia de teste"
OTHER_PASSWORD="outra senha ficticia"
tmp=$(mktemp -d)

step() { printf '\n== %s\n' "$*"; }
fail() { printf 'FALHOU: %s\n' "$*" >&2; exit 1; }

finish() {
  local code=$?
  if [ "$code" -ne 0 ]; then
    docker compose ps --all || true
    docker compose logs --tail=50 || true
  fi
  docker compose down --volumes --timeout 5 >/dev/null 2>&1 || true
  rm -rf "$tmp"
  exit "$code"
}
trap finish EXIT

# until_ok SEGUNDOS COMANDO...: repete o comando até dar certo.
until_ok() {
  local end=$((SECONDS + $1))
  shift
  until "$@"; do
    [ "$SECONDS" -lt "$end" ] || fail "tempo esgotado: $*"
    sleep 1
  done
}

health_is() {
  [ "$(docker inspect --format '{{.State.Health.Status}}' "$(docker compose ps --quiet app)")" = "$1" ]
}

# Responde aos pedidos do comando em um terminal de verdade, como uma pessoa.
set_password() {
  mkfifo "$tmp/keys"
  : >"$tmp/output"
  script -qec "docker compose exec app node --run set-password" /dev/null \
    <"$tmp/keys" >"$tmp/output" &
  local command=$!
  exec 3>"$tmp/keys"
  for prompt in "Nova senha" "Repita a senha"; do
    until_ok 30 grep -q "$prompt" "$tmp/output"
    printf '%s\r' "$1" >&3
  done
  wait "$command" || fail "set-password: $(cat "$tmp/output")"
  exec 3>&-
  rm "$tmp/keys"
  grep -q "Senha definida no banco /data/app.db" "$tmp/output" ||
    fail "set-password não confirmou a senha"
}

# login SENHA CÓDIGO: tenta entrar e confere o código HTTP da resposta.
login() {
  local status
  status=$(curl -s -o /dev/null -w '%{http_code}' -c "$tmp/cookies" \
    -H 'content-type: application/json' \
    -d "{\"password\":\"$1\"}" "$URL/api/login")
  [ "$status" = "$2" ] || fail "login respondeu $status, e não $2"
}

add_service() {
  # O endereço é o próprio contêiner, em uma porta sem nada: não sai para a rede.
  curl -sS --fail -o /dev/null -b "$tmp/cookies" -H 'content-type: application/json' \
    -d "{\"name\":\"$1\",\"url\":\"http://127.0.0.1:9/\",\"interval\":\"5\"}" \
    "$URL/api/services" || fail "o cadastro de $1 foi recusado"
}

status_page() { curl -sS --fail "$URL/status"; }
status_shows() { status_page >"$tmp/page" && grep -q "$1" "$tmp/page"; }

step "Montar a imagem e subir o app"
docker compose up --detach --build --wait
status_shows "Status dos serviços" || fail "/status não abriu"

step "O app roda sem root"
uid=$(docker compose exec -T app stat -c %u /proc/1)
[ "$uid" -ne 0 ] || fail "o app roda como root"

step "Sem senha definida, ninguém entra"
login "$PASSWORD" 503

step "Definir e trocar a senha"
set_password "$PASSWORD"
login "$PASSWORD" 204
set_password "$OTHER_PASSWORD"
login "$PASSWORD" 401
login "$OTHER_PASSWORD" 204
add_service "Servico Alfa"
status_shows "Servico Alfa" || fail "o serviço não aparece"

step "Recriar o contêiner mantém os serviços e a senha"
old=$(docker compose ps --quiet app)
docker compose down
docker compose up --detach --build --wait
[ "$(docker compose ps --quiet app)" != "$old" ] || fail "o contêiner não foi recriado"
status_shows "Servico Alfa" || fail "o serviço sumiu"
login "$OTHER_PASSWORD" 204

step "Fazer backup com o app em execução e restaurar"
docker compose exec app node --run backup &&
  docker compose cp app:/data/backup.db "$tmp/backup.db"
[ "$(head -c 15 "$tmp/backup.db")" = "SQLite format 3" ] || fail "a cópia não é um banco"
add_service "Servico Beta"
status_shows "Servico Beta" || fail "o segundo serviço não aparece"
docker compose stop
head -c 20000 "$tmp/backup.db" >"$tmp/incomplete.db"
if docker compose run --rm -T app node --run restore <"$tmp/incomplete.db"; then
  fail "um backup incompleto foi aceito"
fi
docker compose up --detach --wait
status_shows "Servico Beta" || fail "a restauração recusada mudou os dados"
docker compose stop &&
  docker compose run --rm -T app node --run restore <"$tmp/backup.db"
docker compose up --detach --wait
status_shows "Servico Alfa" || fail "o backup não trouxe o serviço"
if status_shows "Servico Beta"; then fail "o banco não voltou ao backup"; fi
login "$OTHER_PASSWORD" 204

step "O healthcheck acompanha o app"
docker compose kill --signal STOP app
until_ok 90 health_is unhealthy
docker compose kill --signal CONT app
until_ok 60 health_is healthy
status_shows "Servico Alfa" || fail "/status não voltou"

step "Tudo certo"
