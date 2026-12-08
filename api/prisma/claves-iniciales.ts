/**
 * Contraseñas temporales al instalar en un servidor (deploy/vps/desplegar.sh). Los datos de ejemplo traen todos los
 * usuarios con la clave pública de la demo: en un servidor en internet eso no puede quedar así. Da a cada usuario
 * una contraseña temporal al azar que debe cambiar al ingresar, y la imprime para guardarla en un archivo del
 * servidor (nunca en los registros del despliegue).
 */
import { randomInt } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import * as argon2 from 'argon2';
import 'dotenv/config';

const url = new URL(process.env.DATABASE_URL ?? '');
const prisma = new PrismaClient({
  adapter: new PrismaMariaDb({ host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: url.pathname.slice(1), allowPublicKeyRetrieval: true }),
});

// Sin letras que se confunden (l, 1, O, 0) para dictarla sin errores
const LETRAS = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const clave = () => Array.from({ length: 12 }, () => LETRAS[randomInt(LETRAS.length)]).join('');

async function main() {
  const usuarios = await prisma.usuario.findMany({ orderBy: { id: 'asc' }, include: { rol: { select: { nombre: true } } } });
  const lineas = [`Contraseñas temporales del Sistema Hotelero (${new Date().toISOString().slice(0, 10)}).`, 'Cada usuario debe cambiarla al ingresar por primera vez. Borra este archivo cuando las hayas entregado.', ''];
  for (const u of usuarios) {
    const c = clave();
    await prisma.usuario.update({ where: { id: u.id }, data: { password_hash: await argon2.hash(c, { type: argon2.argon2id }), debe_cambiar_clave: true, intentos_fallidos: 0 } });
    lineas.push(`${u.username.padEnd(14)} ${c}   (${u.rol.nombre})`);
  }
  console.log(lineas.join('\n'));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
