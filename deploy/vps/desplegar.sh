#!/usr/bin/env bash
# Instala o actualiza la API del Sistema Hotelero en el VPS. Se puede repetir sin riesgo.
# Uso, en el VPS dentro del repositorio: bash deploy/vps/desplegar.sh
# Lo corre GitHub Actions en cada cambio de main (.github/workflows/desplegar.yml).
set -euo pipefail
cd "$(dirname "$0")"

API_DOMINIO="${API_DOMINIO:-api-hotel.transportesmoquegua.com}"
FRONT_ORIGEN="${FRONT_ORIGEN:-https://hotel.transportesmoquegua.com}"

# Docker con el usuario actual o, si no está en el grupo docker, con sudo
if docker info >/dev/null 2>&1; then DC="docker compose"; D="docker"; else DC="sudo -n docker compose"; D="sudo -n docker"; fi

# Secretos de este servidor: se generan una vez y nunca salen de aquí
if [ ! -f .env ]; then
  umask 077
  {
    echo "MYSQL_ROOT_PASSWORD=$(openssl rand -hex 24)"
    echo "MYSQL_PASSWORD=$(openssl rand -hex 24)"
    echo "JWT_SECRET=$(openssl rand -hex 48)"
    echo "API_DOMINIO=$API_DOMINIO"
    echo "CORS_ORIGENES=$FRONT_ORIGEN"
  } > .env
  echo "Secretos generados en deploy/vps/.env (solo en este servidor)."
fi

echo "== Construyendo y levantando"
$DC up -d --build --remove-orphans

echo "== Esperando a la API"
for i in $(seq 1 72); do
  if $DC exec -T api curl -fsS http://localhost:3000/api/health >/dev/null 2>&1; then echo "API lista"; break; fi
  if [ "$i" = 72 ]; then echo "La API no respondió en 6 minutos"; $DC logs --tail=120 api; exit 1; fi
  sleep 5
done

# Primera instalación: datos iniciales y una contraseña temporal propia para cada usuario
if [ ! -f .sembrado ]; then
  echo "== Primera instalación: datos iniciales"
  $DC exec -T api npx ts-node prisma/seed.ts | tail -3
  umask 077
  $DC exec -T api npx ts-node prisma/claves-iniciales.ts > "$HOME/hotel-credenciales-iniciales.txt"
  touch .sembrado
  echo "Contraseñas temporales guardadas en ~/hotel-credenciales-iniciales.txt (solo en el servidor)."
fi

$D image prune -f >/dev/null || true
$DC ps --format 'table {{.Name}}\t{{.Status}}'
echo "== Salud por HTTPS"
curl -fsS --max-time 20 "https://$API_DOMINIO/api/health" && echo || echo "(HTTPS aún no responde: revisa que $API_DOMINIO apunte a este servidor; Caddy emite el certificado al primer acceso)"
