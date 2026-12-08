#!/usr/bin/env bash
# Instala o actualiza la API del Sistema Hotelero en el VPS. Se puede repetir sin riesgo.
# Lo corre GitHub Actions (.github/workflows/desplegar.yml); a mano, dentro del VPS: bash ~/hotel-tmt/deploy/vps/desplegar.sh
#
# - La API, MySQL y Redis corren en Docker; la API solo escucha en 127.0.0.1:API_PUERTO.
# - El nginx que ya tiene el servidor la publica en API_DOMINIO con su propio certificado (certbot).
#   Los demás sitios de nginx no se tocan.
# - sudo: si pide contraseña, se toma de la variable PW (la manda el flujo por la entrada estándar, nunca por argumentos).
set -euo pipefail
cd "$(dirname "$0")"

API_DOMINIO="${API_DOMINIO:-api-hotel.transportesmoquegua.com}"
FRONT_ORIGEN="${FRONT_ORIGEN:-https://hotel.transportesmoquegua.com}"
API_PUERTO="${API_PUERTO:-3100}"

# sudo sin escribir la contraseña en la línea de comandos ni en la entrada de los programas
if ! sudo -n true 2>/dev/null; then
  [ -n "${PW:-}" ] || { echo "sudo pide contraseña y no llegó PW"; exit 1; }
  ASK="$(mktemp)"; trap 'rm -f "$ASK"' EXIT
  printf '#!/bin/sh\nprintf "%%s\\n" "$PW"\n' > "$ASK"; chmod 700 "$ASK"
  export SUDO_ASKPASS="$ASK" PW
fi
s() { if sudo -n true 2>/dev/null; then sudo "$@"; else sudo -A "$@"; fi; }

echo "== Docker"
if ! command -v docker >/dev/null; then
  s apt-get update -qq
  s env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io >/dev/null
  s env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-v2 >/dev/null 2>&1 \
    || s env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-plugin >/dev/null
  s systemctl enable --now docker
  s usermod -aG docker "$USER" || true
fi
docker_() { if docker info >/dev/null 2>&1; then docker "$@"; else s docker "$@"; fi; }
DC() { docker_ compose "$@"; }
docker_ --version; DC version

# Secretos de este servidor: se generan una vez y nunca salen de aquí
if [ ! -f .env ]; then
  ( umask 077
    { echo "MYSQL_ROOT_PASSWORD=$(openssl rand -hex 24)"
      echo "MYSQL_PASSWORD=$(openssl rand -hex 24)"
      echo "JWT_SECRET=$(openssl rand -hex 48)"
      echo "CORS_ORIGENES=$FRONT_ORIGEN"
      echo "API_PUERTO=$API_PUERTO"
    } > .env )
  echo "Secretos generados en deploy/vps/.env (solo en este servidor)."
fi

echo "== Construyendo y levantando"
DC up -d --build --remove-orphans

echo "== Esperando a la API"
for i in $(seq 1 72); do
  if curl -fsS "http://127.0.0.1:$API_PUERTO/api/health" >/dev/null 2>&1; then echo "API lista"; break; fi
  if [ "$i" = 72 ]; then echo "La API no respondió en 6 minutos"; DC logs --tail=150 api; exit 1; fi
  sleep 5
done

# Primera instalación: datos iniciales y una contraseña temporal propia para cada usuario
if [ ! -f .sembrado ]; then
  echo "== Primera instalación: datos iniciales"
  DC exec -T api npx ts-node prisma/seed.ts </dev/null | tail -2
  ( umask 077; DC exec -T api npx ts-node prisma/claves-iniciales.ts </dev/null > "$HOME/hotel-credenciales-iniciales.txt" )
  touch .sembrado
  echo "Contraseñas temporales guardadas en ~/hotel-credenciales-iniciales.txt (solo en el servidor)."
fi

echo "== nginx para $API_DOMINIO"
SITIO="/etc/nginx/sites-available/$API_DOMINIO"
if ! s test -f "$SITIO"; then
  sed -e "s/__DOMINIO__/$API_DOMINIO/g" -e "s/__PUERTO__/$API_PUERTO/g" nginx-api.conf | s tee "$SITIO" >/dev/null
  s ln -sf "$SITIO" "/etc/nginx/sites-enabled/$API_DOMINIO"
fi
s nginx -t
s systemctl reload nginx

if ! s test -d "/etc/letsencrypt/live/$API_DOMINIO"; then
  echo "== Certificado HTTPS"
  for i in 1 2 3 4 5 6; do
    if s certbot --nginx -d "$API_DOMINIO" --non-interactive --agree-tos --register-unsafely-without-email --redirect; then break; fi
    [ "$i" = 6 ] && { echo "certbot no pudo emitir el certificado (¿el DNS de $API_DOMINIO apunta a este servidor?)"; exit 1; }
    echo "Reintento en 30 s"; sleep 30
  done
fi

docker_ image prune -f >/dev/null || true
DC ps --format 'table {{.Name}}\t{{.Status}}'
echo "== Salud por HTTPS"
curl -fsS --max-time 20 "https://$API_DOMINIO/api/health"; echo
