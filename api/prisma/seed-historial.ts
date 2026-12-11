/**
 * Historia de EJEMPLO para el panel gerencial y los reportes: 60 días de operación inventada pero coherente con el
 * hotel real (Hotel Centro: parejas por horas, pago adelantado, más movimiento de noche y los fines de semana) y con el
 * hostal (estadías largas, cobro al salir, algo de Booking). Cada estadía terminada tiene su comprobante numerado sin
 * saltos, su pago y su movimiento en la caja del turno; las cajas de cada día quedan cerradas con su arqueo.
 * Es determinista (semilla fija): el mismo seed da los mismos números.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { desglosarIgv, montoEnLetras } from '../src/modules/estancias/domain/cobro';
import { FRANJAS_SUGERIDAS, salidaNoche, salidaPorHoras } from '../src/modules/hospedaje/domain/operacion';

type Db = PrismaClient;

export interface ContextoHistorial {
  empresaId: number;
  centroId: number;
  altoId: number;
  usuarios: { recepcion1: number; recepcion2: number; admin: number };
  canales: Array<{ id: number; nombre: string }>;
  turnos: Array<{ id: number; duracion_horas: number }>;
  dias: number;
  /** Hasta cuándo puede terminar una estadía de la historia. */
  hasta: Date;
  /** Habitación → instante antes del cual debe terminar su historia (está ocupada o en limpieza desde entonces). */
  bloqueos?: Record<number, number>;
}

const H = 3_600_000;
const LIMA = 5 * H;

/** mulberry32: pseudoaleatorio con semilla, para que la historia sea la misma en cada carga. */
function azar(semilla: number) {
  let a = semilla >>> 0;
  const r = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const entre = (min: number, max: number) => min + Math.floor(r() * (max - min + 1));
  const peso = <T>(opciones: Array<[T, number]>): T => {
    const total = opciones.reduce((s, [, p]) => s + p, 0);
    let x = r() * total;
    for (const [v, p] of opciones) if ((x -= p) < 0) return v;
    return opciones[opciones.length - 1][0];
  };
  return { r, entre, peso };
}

const NOMBRES = ['Luis', 'Ana', 'Jorge', 'María', 'Pedro', 'Rosa', 'Miguel', 'Carmen', 'José', 'Lucía', 'Raúl', 'Patricia', 'César', 'Elena', 'Víctor', 'Diana', 'Hugo', 'Sofía', 'Andrés', 'Paola', 'Renzo', 'Milagros', 'Iván', 'Karina', 'Óscar', 'Fiorella', 'Marco', 'Jimena', 'Álvaro', 'Gisela'];
const APELLIDOS = ['Quispe', 'Mamani', 'Flores', 'Huamán', 'Rojas', 'Vargas', 'Chávez', 'Ramos', 'Torres', 'Cruz', 'Gutiérrez', 'Mendoza', 'Castillo', 'Salazar', 'Ticona', 'Condori', 'Pari', 'Apaza', 'Ccama', 'Velásquez', 'Paredes', 'Zapata', 'Herrera', 'Medina'];
const EMPRESAS = [
  ['20519284731', 'Transportes Sur Andino S.A.C.'],
  ['20601742218', 'Minera Candarave E.I.R.L.'],
  ['20453816907', 'Agroexport Tacna S.A.'],
  ['20607339124', 'Servicios Técnicos Altiplano S.A.C.'],
] as const;

/** Llegadas por hora del día (Lima): hotel de parejas con picos en la tarde y la noche. */
const PESO_HORA_CENTRO = [3, 2, 1.5, 1, 0.5, 0.3, 0.3, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4, 3.5, 3.5, 4, 5, 6, 6.5, 6, 4.5];
const PESO_HORA_ALTO = [0.2, 0.1, 0, 0, 0, 0, 0.2, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 3.5, 3, 3, 3, 3, 2.5, 2, 1.5, 1, 0.5];

export async function sembrarHistorial(prisma: Db, c: ContextoHistorial) {
  const rnd = azar(Number(process.env.SEMILLA_HISTORIA ?? 20261130));
  const ahora = Date.now();

  // Clientes de paso (DNI) y empresas (RUC) para las facturas
  const [dni, ruc] = await Promise.all([
    prisma.tipo_documento_identidad.findFirstOrThrow({ where: { codigo_sunat: '1' } }),
    prisma.tipo_documento_identidad.findFirstOrThrow({ where: { codigo_sunat: '6' } }),
  ]);
  const usados = new Set((await prisma.cliente.findMany({ select: { numero_documento: true } })).map((x) => x.numero_documento));
  const personas: Prisma.clienteCreateManyInput[] = [];
  while (personas.length < 70) {
    const doc = String(rnd.entre(40_000_000, 79_999_999));
    if (usados.has(doc)) continue;
    usados.add(doc);
    personas.push({
      empresa_id: c.empresaId, tipo_documento_id: dni.id, numero_documento: doc, pais_codigo: 'PE',
      nombres: NOMBRES[rnd.entre(0, NOMBRES.length - 1)], apellidos: `${APELLIDOS[rnd.entre(0, APELLIDOS.length - 1)]} ${APELLIDOS[rnd.entre(0, APELLIDOS.length - 1)]}`,
    });
  }
  await prisma.cliente.createMany({ data: personas });
  await prisma.cliente.createMany({ data: EMPRESAS.map(([doc, razon]) => ({ empresa_id: c.empresaId, tipo_documento_id: ruc.id, numero_documento: doc, razon_social: razon, pais_codigo: 'PE', direccion: 'Tacna' })) });
  const clientes = await prisma.cliente.findMany({ where: { numero_documento: { in: personas.map((p) => p.numero_documento) } } });
  const empresas = await prisma.cliente.findMany({ where: { numero_documento: { in: EMPRESAS.map(([d]) => d) } } });

  // Catálogos
  const [habs, tarifas, series, metodos, zz, afecto, pen, venta, cajas, tiposComp] = await Promise.all([
    prisma.habitacion.findMany({ where: { sucursal_id: { in: [c.centroId, c.altoId] } }, include: { tipo_habitacion: true } }),
    prisma.tarifa.findMany({ where: { sucursal_id: { in: [c.centroId, c.altoId] } } }),
    prisma.serie.findMany({ where: { sucursal_id: { in: [c.centroId, c.altoId] } }, include: { tipo_comprobante: true } }),
    prisma.metodo_pago.findMany(),
    prisma.unidad_medida.findFirstOrThrow({ where: { codigo_sunat: 'ZZ' } }),
    prisma.tipo_afectacion_igv.findFirstOrThrow({ where: { codigo_sunat: '10' } }),
    prisma.moneda.findUniqueOrThrow({ where: { codigo_iso: 'PEN' } }),
    prisma.concepto_movimiento.findUniqueOrThrow({ where: { ambito_codigo: { ambito: 'CAJA', codigo: 'VENTA' } } }),
    prisma.caja.findMany({ where: { sucursal_id: { in: [c.centroId, c.altoId] } } }),
    prisma.tipo_comprobante.findMany(),
  ]);
  const metodo = (cod: string) => metodos.find((m) => m.codigo === cod)!;
  const turno = (horas: number) => c.turnos.find((t) => t.duracion_horas === horas)!;
  const precio = (suc: number, tipoId: number, canalId: number, horas: number) =>
    Number(tarifas.find((t) => t.sucursal_id === suc && t.tipo_habitacion_id === tipoId && t.canal_venta_id === canalId && t.turno_id === turno(horas).id)!.precio);
  const correlativo = new Map<number, number>();

  // Una caja por día y sucursal: abre a las 7:00 y cierra a las 6:59 del día siguiente (turno de recepción)
  type Sesion = { id: bigint; efectivo: number; ultimo: number; apertura: number; metodos: Map<number, number> };
  const sesiones = new Map<string, Sesion>();
  const abierta = new Map<number, Sesion>();
  // Cierre con arqueo (casi siempre cuadra; a veces falta o sobra algo de sencillo)
  const DENOMINACIONES = [200, 100, 50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1];
  const cerrar = async (s: Sesion) => {
    const sistema = 100 + s.efectivo;
    // A las 6:59 del día siguiente, o poco después del último cobro si es la caja de hoy
    const cierre = Math.max(s.ultimo + 5 * 60_000, Math.min(s.apertura + 24 * H - 60_000, c.hasta.getTime()));
    const diferencia = rnd.peso<number>([[0, 85], [-0.5, 6], [-1, 4], [1, 3], [-10, 2]]);
    // Revisión del supervisor (liquidación formal): lo antiguo ya está conforme; lo de los últimos dos días, pendiente
    const reciente = c.hasta.getTime() - cierre < 2 * 24 * H;
    const revision = reciente ? 'PENDIENTE' : diferencia <= -10 ? 'OBSERVADA' : 'CONFORME';
    await prisma.caja_sesion.update({
      where: { id: s.id },
      data: {
        estado: 'CERRADA', fecha_cierre: new Date(cierre), monto_cierre_sistema: sistema.toFixed(2), monto_cierre_declarado: (sistema + diferencia).toFixed(2),
        observaciones: diferencia === 0 ? null : diferencia < 0 ? 'Faltó sencillo al dar vuelto en la madrugada; se avisó al supervisor' : 'Sobró sencillo: un cliente no esperó su vuelto',
        revision_estado: revision,
        ...(revision !== 'PENDIENTE' && {
          revisado_por: c.usuarios.admin, revisado_at: new Date(cierre + 10 * H),
          revision_comentario: revision === 'OBSERVADA' ? 'Faltante mayor a S/ 5: se descuenta según política' : null,
        }),
      },
    });
    // Arqueo por método (lo esperado contra lo declarado) y conteo del efectivo por billetes y monedas
    const efectivoId = metodo('EFECTIVO').id;
    const arqueo = new Map(s.metodos);
    arqueo.set(efectivoId, (arqueo.get(efectivoId) ?? 0) + 100);
    await prisma.caja_arqueo.createMany({
      data: [...arqueo.entries()].map(([metodoId, esperado]) => ({
        caja_sesion_id: s.id, metodo_pago_id: metodoId, esperado: esperado.toFixed(2), declarado: (esperado + (metodoId === efectivoId ? diferencia : 0)).toFixed(2),
      })),
    });
    let resto = Math.round((sistema + diferencia) * 10);
    const conteo: Array<{ caja_sesion_id: bigint; denominacion: number; cantidad: number }> = [];
    for (const d of DENOMINACIONES) {
      const cantidad = Math.floor(resto / Math.round(d * 10));
      if (cantidad > 0) {
        conteo.push({ caja_sesion_id: s.id, denominacion: d, cantidad });
        resto -= cantidad * Math.round(d * 10);
      }
    }
    await prisma.caja_arqueo_denominacion.createMany({ data: conteo });
  };
  const sesionDe = async (suc: number, instante: number) => {
    const local = new Date(instante - LIMA - 7 * H).toISOString().slice(0, 10);
    const clave = `${suc}-${local}`;
    let s = sesiones.get(clave);
    if (!s) {
      // Una sola caja abierta por recepción: se cierra la del día anterior
      const anterior = abierta.get(suc);
      if (anterior) await cerrar(anterior);
      const apertura = new Date(Date.parse(`${local}T07:00:00Z`) + LIMA);
      const creada = await prisma.caja_sesion.create({
        data: { caja_id: cajas.find((x) => x.sucursal_id === suc)!.id, usuario_id: c.usuarios.recepcion1, fecha_apertura: apertura, monto_apertura: 100 },
      });
      s = { id: creada.id, efectivo: 0, ultimo: apertura.getTime(), apertura: apertura.getTime(), metodos: new Map() };
      sesiones.set(clave, s);
      abierta.set(suc, s);
    }
    return s;
  };

  type Plan = { suc: number; hab: (typeof habs)[number]; checkin: number; salida: number; checkout: number; horas: number; canal: (typeof c.canales)[number]; pagoAlEntrar: boolean; momento: number };
  const planes: Plan[] = [];
  const libre = new Map<number, number>(); // habitación → libre desde (con 30 min de limpieza)
  const inicio = Date.parse(`${new Date(ahora - LIMA).toISOString().slice(0, 10)}T00:00:00Z`) + LIMA - c.dias * 24 * H;

  for (let d = 0; d <= c.dias; d++) {
    const dia = inicio + d * 24 * H;
    const semana = new Date(dia - LIMA + 12 * H).getUTCDay(); // 0 domingo … 6 sábado
    const tendencia = d / c.dias; // el último mes viene creciendo
    for (const suc of [c.centroId, c.altoId]) {
      const centro = suc === c.centroId;
      const base = centro ? 10 + Math.round(5 * tendencia) : 4 + Math.round(1.5 * tendencia);
      const extra = semana === 5 || semana === 6 ? (centro ? 7 : 2) : semana === 0 ? (centro ? 3 : 1) : 0;
      const llegadas = Math.max(2, base + extra + rnd.entre(-2, 2));
      const horasLlegada = Array.from({ length: llegadas }, () => rnd.peso((centro ? PESO_HORA_CENTRO : PESO_HORA_ALTO).map((p, i) => [i, p] as [number, number])));
      horasLlegada.sort((a, b) => a - b);
      for (const hl of horasLlegada) {
        const checkin = dia + hl * H + rnd.entre(0, 59) * 60_000;
        let horas = centro
          ? rnd.peso<number>([[3, 20], [4, 48], [6, 15], [12, 5], [24, hl >= 20 || hl < 3 ? 25 : 4]])
          : rnd.peso<number>([[6, 10], [12, 35], [24, 55]]);
        let salida: number;
        if (centro) {
          try {
            salida = horas === 24 ? salidaNoche(new Date(checkin), '09:00', 1).getTime() : salidaPorHoras(new Date(checkin), horas, 1, FRANJAS_SUGERIDAS).salida.getTime();
          } catch {
            horas = 24; // no cabe por horas: vende la noche
            salida = salidaNoche(new Date(checkin), '09:00', 1).getTime();
          }
        } else {
          salida = checkin + horas * H;
        }
        // Algunos se van antes (las parejas casi nunca agotan el turno completo)
        const checkout = salida - rnd.entre(0, horas >= 12 ? 90 : 40) * 60_000;
        if (checkout > c.hasta.getTime()) continue;
        // La base compara la salida prevista con las estadías en curso: tampoco puede pasar de su ingreso
        const candidatas = habs.filter((x) => x.sucursal_id === suc && (libre.get(x.id) ?? 0) <= checkin && Math.max(checkout + 30 * 60_000, salida) <= (c.bloqueos?.[x.id] ?? Infinity));
        if (!candidatas.length) continue;
        // La doble sale menos (es para grupos)
        const hab = rnd.peso(candidatas.map((x) => [x, x.tipo_habitacion.nombre === 'Doble' && centro ? 1 : 4] as [typeof x, number]));
        libre.set(hab.id, checkout + 30 * 60_000);
        const canal = centro ? rnd.peso([[c.canales[0], 88], [c.canales[2], 12]]) : rnd.peso([[c.canales[0], 55], [c.canales[1], 30], [c.canales[2], 15]]);
        planes.push({ suc, hab, checkin, salida, checkout, horas, canal, pagoAlEntrar: centro, momento: centro ? checkin + rnd.entre(1, 4) * 60_000 : checkout });
      }
    }
  }

  // Se emite en orden de cobro: la numeración y las cajas siguen el tiempo
  planes.sort((a, b) => a.momento - b.momento);
  for (const p of planes) {
    const centro = p.suc === c.centroId;
    const empresa = !centro && rnd.r() < 0.18 ? empresas[rnd.entre(0, empresas.length - 1)] : centro && rnd.r() < 0.03 ? empresas[rnd.entre(0, empresas.length - 1)] : null;
    const huesped = clientes[rnd.entre(0, clientes.length - 1)];
    const unitario = precio(p.suc, p.hab.tipo_habitacion_id, p.canal.id, p.horas);
    const usuarioTurno = (t: number) => {
      const hl = new Date(t - LIMA).getUTCHours();
      return hl >= 7 && hl < 19 ? c.usuarios.recepcion1 : c.usuarios.recepcion2;
    };
    const e = await prisma.estancia.create({
      data: {
        sucursal_id: p.suc, habitacion_id: p.hab.id, canal_venta_id: p.canal.id, turno_id: turno(p.horas).id, estado: 'FINALIZADA',
        checkin_at: new Date(p.checkin), checkout_previsto: new Date(p.salida), checkout_at: new Date(p.checkout), cantidad_turnos: 1, precio_unitario: unitario,
        procedencia: 'Tacna, Perú', motivo_viaje: centro ? 'Otros' : rnd.peso([['Turismo', 3], ['Negocios', 2], ['Trabajo', 2]]),
        usuario_checkin_id: usuarioTurno(p.checkin), usuario_checkout_id: usuarioTurno(p.checkout),
        estancia_huesped: { create: [{ cliente_id: huesped.id, es_titular: true }] },
      },
    });

    // Comprobante: al ingreso en el hotel de parejas, al salir en el hostal
    const momento = p.momento;
    const tipo = empresa ? 'FACTURA' : centro && rnd.r() < 0.06 ? 'INTERNO' : 'BOLETA';
    const serie = series.find((s) => s.sucursal_id === p.suc && s.tipo_comprobante.codigo === tipo)!;
    const numero = (correlativo.get(serie.id) ?? 0) + 1;
    correlativo.set(serie.id, numero);
    const total = unitario.toFixed(2);
    const des = desglosarIgv(Math.round(unitario * 100));
    const interno = tipo === 'INTERNO';
    const lima = new Date(momento - LIMA).toISOString();
    const forma = p.canal.nombre === 'Booking' && rnd.r() < 0.5 ? 'OTA' : centro ? rnd.peso([['EFECTIVO', 55], ['CULQI', 35], ['YAPE', 10]]) : rnd.peso([['EFECTIVO', 45], ['TARJETA', 35], ['YAPE', 20]]);
    const sesion = await sesionDe(p.suc, momento);
    const unidad = p.horas === 24 ? '1 noche' : `1 × turno de ${p.horas} h`;
    const comp = await prisma.comprobante.create({
      data: {
        sucursal_id: p.suc, serie_id: serie.id, tipo_comprobante_id: tiposComp.find((t) => t.codigo === tipo)!.id, serie: serie.serie, numero,
        fecha_emision: new Date(`${lima.slice(0, 10)}T00:00:00Z`), hora_emision: new Date(`1970-01-01T${lima.slice(11, 19)}Z`),
        cliente_id: empresa?.id ?? huesped.id, cliente_tipo_doc: empresa ? '6' : '1', cliente_num_doc: (empresa ?? huesped).numero_documento,
        cliente_nombre: empresa ? empresa.razon_social! : `${huesped.nombres} ${huesped.apellidos}`, cliente_direccion: empresa ? 'Tacna' : null,
        moneda_id: pen.id, estancia_id: e.id, caja_sesion_id: sesion.id, estado_sunat: interno ? 'NO_APLICA' : 'PENDIENTE',
        total_gravada: (des.valorVenta / 100).toFixed(2), total_igv: (des.igv / 100).toFixed(2), total, monto_letras: montoEnLetras(total), usuario_id: usuarioTurno(momento),
        comprobante_detalle: {
          create: [{
            item: 1, estancia_id: e.id, descripcion: `Hospedaje hab. ${p.hab.numero} (${p.hab.tipo_habitacion.nombre}) · ${unidad}`, unidad_medida_id: zz.id, tipo_afectacion_igv_id: afecto.id,
            cantidad: 1, valor_unitario: (des.valorVenta / 100).toFixed(4), precio_unitario: total, valor_venta: (des.valorVenta / 100).toFixed(2), igv: (des.igv / 100).toFixed(2), total,
          }],
        },
      },
    });
    const pago = await prisma.comprobante_pago.create({
      data: { comprobante_id: comp.id, metodo_pago_id: metodo(forma).id, monto: total, referencia: forma === 'CULQI' ? `chr_${comp.id}` : forma === 'OTA' ? `BK-${4400000 + Number(comp.id)}` : null },
    });
    await prisma.caja_movimiento.create({
      data: {
        caja_sesion_id: sesion.id, concepto_movimiento_id: venta.id, metodo_pago_id: metodo(forma).id, monto: total, comprobante_pago_id: pago.id,
        descripcion: `${serie.serie}-${String(numero).padStart(8, '0')} · hab. ${p.hab.numero}`, usuario_id: usuarioTurno(momento), fecha_hora: new Date(momento),
      },
    });
    if (forma === 'EFECTIVO') sesion.efectivo += unitario;
    sesion.metodos.set(metodo(forma).id, (sesion.metodos.get(metodo(forma).id) ?? 0) + unitario);
    sesion.ultimo = Math.max(sesion.ultimo, momento);
  }

  for (const s of abierta.values()) await cerrar(s);
  for (const [serieId, n] of correlativo) await prisma.serie.update({ where: { id: serieId }, data: { correlativo_actual: n } });
  return { estadias: planes.length, cajas: sesiones.size, correlativos: correlativo };
}
