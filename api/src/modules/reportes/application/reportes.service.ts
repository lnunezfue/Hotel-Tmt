import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { calcularIndicadores, EstadiaIndicador, horasPorDia } from '../domain/indicadores';
import { Columna, diaLima, inicioDiaLima, periodoAnterior, ReglaReporteError, Reporte, sumarDias, Tarjeta, validarRango, Valor, variacion } from '../domain/reporte';

export interface FiltrosReporte {
  desde?: string;
  hasta?: string;
  canalId?: number;
  estado?: string;
  tipo?: string;
  usuarioId?: number;
  soloExtranjeros?: boolean;
}

export const CATALOGO = [
  { codigo: 'indicadores', titulo: 'Indicadores de ocupación', descripcion: 'Ocupación por horas, rotación, tarifa media y RevPAR', rango: true },
  { codigo: 'ventas', titulo: 'Ventas (resumido)', descripcion: 'Comprobantes emitidos por día, canal y tipo', rango: true },
  { codigo: 'ventas-detalle', titulo: 'Ventas (detallado)', descripcion: 'Cada línea de cada comprobante', rango: true },
  { codigo: 'estadistico', titulo: 'Estadístico comparativo', descripcion: 'Este periodo contra el anterior, por canal, tipo y turno', rango: true },
  { codigo: 'reservas', titulo: 'Reservas', descripcion: 'Por fecha de llegada, canal y estado', rango: true },
  { codigo: 'libro-huespedes', titulo: 'Libro de huéspedes', descripcion: 'Registro de entrada y salida, con filtro de no domiciliados', rango: true },
  { codigo: 'liquidacion-cajero', titulo: 'Liquidación de cajeros', descripcion: 'Turnos de caja con su arqueo por método', rango: true },
  { codigo: 'comprobantes-sunat', titulo: 'Comprobantes por estado SUNAT', descripcion: 'Pendientes, observados y rechazados', rango: true },
  { codigo: 'compras', titulo: 'Compras (resumido)', descripcion: 'Comprobantes de proveedores por día y proveedor, en soles', rango: true },
  { codigo: 'compras-detalle', titulo: 'Compras (detallado)', descripcion: 'Cada producto comprado, con su costo', rango: true },
  { codigo: 'registro-ventas', titulo: 'Registro de ventas', descripcion: 'Formato 14.1 de toda la empresa (RUC), para cuadrar con la propuesta del SIRE', rango: true },
  { codigo: 'estado-habitaciones', titulo: 'Estado de habitaciones', descripcion: 'Situación de cada habitación ahora', rango: false },
] as const;
export type CodigoReporte = (typeof CATALOGO)[number]['codigo'];

const c = (titulo: string, clave: string, tipo: Columna['tipo'] = 'texto'): Columna => ({ clave, titulo, tipo });
const num = (d: Prisma.Decimal | number | null | undefined) => (d === null || d === undefined ? 0 : Number(d));
const r2 = (n: number) => Math.round(n * 100) / 100;
const nombreCliente = (x: { nombre_completo: string | null; razon_social: string | null }) => x.nombre_completo ?? x.razon_social ?? '';
const ESTADOS_EXCLUIDOS_VENTA = ['ANULADO', 'RECHAZADO'] as const;

/** Reportes de la sucursal del token (spec S-13). Todo en días de Lima. */
@Injectable()
export class ReportesService {
  constructor(private readonly prisma: PrismaService) {}

  catalogo() {
    return CATALOGO;
  }

  async generar(sucursalId: number, codigo: string, f: FiltrosReporte): Promise<Reporte> {
    const meta = CATALOGO.find((x) => x.codigo === codigo);
    if (!meta) throw new NotFoundException('El reporte no existe');
    const desde = f.desde ?? diaLima(new Date());
    const hasta = f.hasta ?? desde;
    if (meta.rango) {
      try {
        validarRango(desde, hasta);
      } catch (e) {
        if (e instanceof ReglaReporteError) throw new BadRequestException(e.message);
        throw e;
      }
    }
    const sucursal = await this.prisma.sucursal.findUniqueOrThrow({ where: { id: sucursalId }, select: { nombre: true } });
    const base = { codigo, titulo: meta.titulo, sucursal: sucursal.nombre, generado: new Date().toISOString() };
    const rango = meta.rango ? [{ etiqueta: 'Desde', valor: desde }, { etiqueta: 'Hasta', valor: hasta }] : [];
    const p = { sucursalId, desde, hasta, f };
    const cuerpo = await this.cuerpo(codigo as CodigoReporte, p);
    return { ...base, ...cuerpo, filtros: [...rango, ...(cuerpo.filtros ?? [])] };
  }

  private cuerpo(codigo: CodigoReporte, p: P): Promise<Omit<Reporte, 'codigo' | 'titulo' | 'sucursal' | 'generado' | 'filtros'> & { filtros?: Reporte['filtros'] }> {
    switch (codigo) {
      case 'indicadores': return this.indicadores(p);
      case 'ventas': return this.ventas(p);
      case 'ventas-detalle': return this.ventasDetalle(p);
      case 'estadistico': return this.estadistico(p);
      case 'reservas': return this.reservas(p);
      case 'libro-huespedes': return this.libro(p);
      case 'liquidacion-cajero': return this.liquidacion(p);
      case 'comprobantes-sunat': return this.comprobantesSunat(p);
      case 'estado-habitaciones': return this.estadoHabitaciones(p);
      case 'compras': return this.compras(p);
      case 'compras-detalle': return this.comprasDetalle(p);
      case 'registro-ventas': return this.registroVentas(p);
    }
  }

  // ── Indicadores (RF-REP-09) ─────────────────────────────────────

  private async estadiasIndicador(sucursalId: number, desde: string, hasta: string) {
    const inicio = inicioDiaLima(desde);
    const fin = inicioDiaLima(sumarDias(hasta, 1));
    const ahora = new Date();
    // Las que se cruzan con el rango (para las horas) y, entre ellas, las que ingresaron en él (para ingreso y conteo)
    const filas = await this.prisma.estancia.findMany({
      where: { sucursal_id: sucursalId, estado: { not: 'ANULADA' }, checkin_at: { lt: fin }, OR: [{ checkout_at: { gt: inicio } }, { checkout_at: null }] },
      select: { checkin_at: true, checkout_at: true, checkout_previsto: true, estado: true, precio_unitario: true, cantidad_turnos: true, canal_venta_id: true, turno_id: true, habitacion: { select: { tipo_habitacion_id: true } } },
    });
    const todas = filas.map((e) => ({
      inicio: e.checkin_at,
      // Una estadía en curso ocupa hasta ahora; una cerrada, hasta su salida real
      fin: e.checkout_at ?? (e.estado === 'ACTIVA' ? ahora : e.checkout_previsto),
      ingresoCentimos: Math.round(num(e.precio_unitario) * 100) * e.cantidad_turnos,
      canalId: e.canal_venta_id,
      turnoId: e.turno_id,
      tipoId: e.habitacion.tipo_habitacion_id,
      ingresoEnRango: e.checkin_at >= inicio,
    }));
    return { todas, ingresadas: todas.filter((e) => e.ingresoEnRango) };
  }

  private async indicadoresDe(sucursalId: number, desde: string, hasta: string) {
    const habitaciones = await this.prisma.habitacion.count({ where: { sucursal_id: sucursalId, activo: true } });
    const { todas, ingresadas } = await this.estadiasIndicador(sucursalId, desde, hasta);
    const porDia = horasPorDia(todas, desde, hasta);
    const horas = [...porDia.values()].reduce((s, h) => s + h, 0);
    return { ind: calcularIndicadores({ habitaciones, desde, hasta, estadias: ingresadas as EstadiaIndicador[], horas }), porDia, ingresadas, habitaciones };
  }

  private async indicadores({ sucursalId, desde, hasta }: P) {
    const actual = await this.indicadoresDe(sucursalId, desde, hasta);
    const ant = periodoAnterior(desde, hasta);
    const previo = (await this.indicadoresDe(sucursalId, ant.desde, ant.hasta)).ind;
    const { ind, porDia, ingresadas, habitaciones } = actual;
    const ingresoDia = new Map<string, { n: number; cent: number }>();
    for (const e of ingresadas) {
      const d = diaLima(e.inicio);
      const x = ingresoDia.get(d) ?? { n: 0, cent: 0 };
      ingresoDia.set(d, { n: x.n + 1, cent: x.cent + e.ingresoCentimos });
    }
    const filas = [...porDia.entries()].map(([dia, h]) => {
      const x = ingresoDia.get(dia) ?? { n: 0, cent: 0 };
      return {
        fecha: dia,
        estadias: x.n,
        horas: Math.round(h * 10) / 10,
        ocupacion: habitaciones ? Math.min(100, Math.round((h / (habitaciones * 24)) * 1000) / 10) : 0,
        ingreso: x.cent / 100,
        revpar: habitaciones ? r2(x.cent / 100 / habitaciones) : 0,
      };
    });
    const tarjetas: Tarjeta[] = [
      { etiqueta: 'Ocupación (por horas)', valor: ind.ocupacion, tipo: 'porcentaje', variacion: variacion(ind.ocupacion, previo.ocupacion) },
      { etiqueta: 'Estadías', valor: ind.estadias, tipo: 'numero', variacion: variacion(ind.estadias, previo.estadias) },
      { etiqueta: 'Rotación por habitación al día', valor: ind.rotacion, tipo: 'numero', variacion: variacion(ind.rotacion, previo.rotacion) },
      { etiqueta: 'Tarifa media por estadía', valor: ind.tarifaMedia, tipo: 'moneda', variacion: variacion(ind.tarifaMedia, previo.tarifaMedia) },
      { etiqueta: 'RevPAR (ingreso por habitación al día)', valor: ind.revpar, tipo: 'moneda', variacion: variacion(ind.revpar, previo.revpar) },
      { etiqueta: 'Estadía media (horas)', valor: ind.estadiaMediaHoras, tipo: 'numero', variacion: variacion(ind.estadiaMediaHoras, previo.estadiaMediaHoras) },
      { etiqueta: 'Ingreso de hospedaje', valor: ind.ingreso, tipo: 'moneda', variacion: variacion(ind.ingreso, previo.ingreso) },
    ];
    return {
      filtros: [{ etiqueta: 'Habitaciones', valor: String(habitaciones) }, { etiqueta: 'Comparado con', valor: `${ant.desde} a ${ant.hasta}` }],
      columnas: [c('Fecha', 'fecha', 'fecha'), c('Estadías', 'estadias', 'numero'), c('Horas ocupadas', 'horas', 'numero'), c('Ocupación', 'ocupacion', 'porcentaje'), c('Ingreso', 'ingreso', 'moneda'), c('RevPAR', 'revpar', 'moneda')],
      filas,
      totales: { fecha: 'Total', estadias: ind.estadias, horas: ind.horasOcupadas, ocupacion: ind.ocupacion, ingreso: ind.ingreso, revpar: ind.revpar },
      tarjetas,
      series: [
        { nombre: 'Ocupación', tipo: 'porcentaje' as const, puntos: filas.map((x) => ({ x: x.fecha, y: x.ocupacion })) },
        { nombre: 'Ingreso de hospedaje', tipo: 'moneda' as const, puntos: filas.map((x) => ({ x: x.fecha, y: x.ingreso })) },
      ],
    };
  }

  // ── Ventas (RF-REP-05, 07) ──────────────────────────────────────

  private whereVentas({ sucursalId, desde, hasta, f }: P): Prisma.comprobanteWhereInput {
    return {
      sucursal_id: sucursalId,
      fecha_emision: { gte: new Date(`${desde}T00:00:00Z`), lte: new Date(`${hasta}T00:00:00Z`) },
      estado_sunat: { notIn: [...ESTADOS_EXCLUIDOS_VENTA] },
      ...(f.tipo && { tipo_comprobante: { codigo: f.tipo } }),
      ...(f.canalId && { estancia: { canal_venta_id: f.canalId } }),
    };
  }

  private async filtrosVenta(f: FiltrosReporte) {
    const out: Reporte['filtros'] = [];
    if (f.canalId) out.push({ etiqueta: 'Canal', valor: (await this.prisma.canal_venta.findUnique({ where: { id: f.canalId } }))?.nombre ?? String(f.canalId) });
    if (f.tipo) out.push({ etiqueta: 'Tipo', valor: f.tipo });
    return out;
  }

  private async ventas(p: P) {
    const filas = await this.prisma.comprobante.findMany({
      where: this.whereVentas(p),
      orderBy: [{ fecha_emision: 'asc' }, { hora_emision: 'asc' }],
      include: { tipo_comprobante: true, estancia: { select: { canal_venta: { select: { nombre: true } } } } },
    });
    const signo = (codigo: string) => (codigo === 'NOTA_CREDITO' ? -1 : 1);
    const out = filas.map((x) => {
      const s = signo(x.tipo_comprobante.codigo);
      return {
        fecha: x.fecha_emision.toISOString().slice(0, 10),
        documento: `${x.serie}-${String(x.numero).padStart(8, '0')}`,
        tipo: x.tipo_comprobante.descripcion,
        cliente: x.cliente_nombre,
        docCliente: x.cliente_num_doc,
        canal: x.estancia?.canal_venta.nombre ?? '—',
        gravada: s * num(x.total_gravada),
        exportacion: s * num(x.total_exportacion),
        igv: s * num(x.total_igv),
        descuento: s * r2(num(x.descuento_global) + num(x.descuento_igv)),
        total: s * num(x.total),
        estado: x.estado_sunat,
      };
    });
    const suma = (k: 'gravada' | 'exportacion' | 'igv' | 'descuento' | 'total') => r2(out.reduce((acc, x) => acc + x[k], 0));
    const porDia = new Map<string, number>();
    for (let d = p.desde; d <= p.hasta; d = sumarDias(d, 1)) porDia.set(d, 0);
    for (const x of out) porDia.set(x.fecha, r2((porDia.get(x.fecha) ?? 0) + x.total));
    const porTipo = new Map<string, number>();
    for (const x of out) porTipo.set(x.tipo, r2((porTipo.get(x.tipo) ?? 0) + x.total));
    const total = suma('total');
    return {
      filtros: await this.filtrosVenta(p.f),
      columnas: [
        c('Fecha', 'fecha', 'fecha'), c('Documento', 'documento'), c('Tipo', 'tipo'), c('Cliente', 'cliente'), c('Doc. cliente', 'docCliente'), c('Canal', 'canal'),
        c('Base', 'gravada', 'moneda'), c('Exportación', 'exportacion', 'moneda'), c('IGV', 'igv', 'moneda'), c('Descuento', 'descuento', 'moneda'), c('Total', 'total', 'moneda'), c('Estado SUNAT', 'estado'),
      ],
      filas: out,
      totales: { fecha: 'Total', gravada: suma('gravada'), exportacion: suma('exportacion'), igv: suma('igv'), descuento: suma('descuento'), total },
      tarjetas: [
        { etiqueta: 'Total vendido', valor: total, tipo: 'moneda' as const },
        { etiqueta: 'Comprobantes', valor: out.length, tipo: 'numero' as const },
        { etiqueta: 'Ticket promedio', valor: out.length ? r2(total / out.length) : 0, tipo: 'moneda' as const },
        { etiqueta: 'Descuentos otorgados', valor: suma('descuento'), tipo: 'moneda' as const },
      ],
      series: [
        { nombre: 'Ventas por día', tipo: 'moneda' as const, puntos: [...porDia.entries()].map(([x, y]) => ({ x, y })) },
        { nombre: 'Ventas por tipo de comprobante', tipo: 'moneda' as const, puntos: [...porTipo.entries()].map(([x, y]) => ({ x, y })) },
      ],
    };
  }

  private async ventasDetalle(p: P) {
    const filas = await this.prisma.comprobante_detalle.findMany({
      where: { comprobante: this.whereVentas(p) },
      orderBy: [{ comprobante: { fecha_emision: 'asc' } }, { comprobante_id: 'asc' }, { item: 'asc' }],
      include: {
        comprobante: { select: { serie: true, numero: true, fecha_emision: true, cliente_nombre: true, tipo_comprobante: { select: { codigo: true } } } },
        producto: { select: { categoria: { select: { nombre: true } } } },
      },
    });
    const out = filas.map((d) => {
      const s = d.comprobante.tipo_comprobante.codigo === 'NOTA_CREDITO' ? -1 : 1;
      return {
        fecha: d.comprobante.fecha_emision.toISOString().slice(0, 10),
        documento: `${d.comprobante.serie}-${String(d.comprobante.numero).padStart(8, '0')}`,
        cliente: d.comprobante.cliente_nombre,
        item: d.item,
        descripcion: d.descripcion,
        categoria: d.producto?.categoria.nombre ?? (d.estancia_id ? 'Hospedaje' : 'Otros'),
        cantidad: num(d.cantidad),
        precio: num(d.precio_unitario),
        base: s * num(d.valor_venta),
        igv: s * num(d.igv),
        total: s * num(d.total),
      };
    });
    const porCategoria = new Map<string, number>();
    for (const x of out) porCategoria.set(x.categoria, r2((porCategoria.get(x.categoria) ?? 0) + x.total));
    return {
      filtros: await this.filtrosVenta(p.f),
      columnas: [
        c('Fecha', 'fecha', 'fecha'), c('Documento', 'documento'), c('Cliente', 'cliente'), c('Ítem', 'item', 'numero'), c('Descripción', 'descripcion'), c('Categoría', 'categoria'),
        c('Cantidad', 'cantidad', 'numero'), c('Precio', 'precio', 'moneda'), c('Base', 'base', 'moneda'), c('IGV', 'igv', 'moneda'), c('Total', 'total', 'moneda'),
      ],
      filas: out,
      totales: { fecha: 'Total', base: r2(out.reduce((s, x) => s + x.base, 0)), igv: r2(out.reduce((s, x) => s + x.igv, 0)), total: r2(out.reduce((s, x) => s + x.total, 0)) },
      series: [{ nombre: 'Ventas por categoría', tipo: 'moneda' as const, puntos: [...porCategoria.entries()].map(([x, y]) => ({ x, y })) }],
    };
  }

  // ── Compras (RF-REP-04) ─────────────────────────────────────────

  private whereCompras({ sucursalId, desde, hasta }: P): Prisma.compraWhereInput {
    return { sucursal_id: sucursalId, estado: 'REGISTRADA', fecha_emision: { gte: new Date(`${desde}T00:00:00Z`), lte: new Date(`${hasta}T00:00:00Z`) } };
  }

  /** Compras registradas (las anuladas no cuentan), con su equivalente en soles al tipo de cambio del documento. */
  private async compras(p: P) {
    const filas = await this.prisma.compra.findMany({
      where: this.whereCompras(p),
      orderBy: [{ fecha_emision: 'asc' }, { id: 'asc' }],
      include: { proveedor: { select: { razon_social: true, numero_documento: true } }, tipo_comprobante: { select: { descripcion: true } }, moneda: { select: { codigo_iso: true } } },
    });
    const out = filas.map((x) => {
      const tc = x.moneda.codigo_iso === 'PEN' ? 1 : num(x.tipo_cambio);
      return {
        fecha: x.fecha_emision.toISOString().slice(0, 10),
        documento: `${x.serie}-${x.numero}`,
        tipo: x.tipo_comprobante.descripcion,
        proveedor: x.proveedor.razon_social,
        ruc: x.proveedor.numero_documento,
        moneda: x.moneda.codigo_iso,
        tipoCambio: tc,
        base: r2(num(x.subtotal) * tc),
        igv: r2(num(x.igv) * tc),
        total: r2(num(x.total) * tc),
      };
    });
    const suma = (k: 'base' | 'igv' | 'total') => r2(out.reduce((acc, x) => acc + x[k], 0));
    const porDia = new Map<string, number>();
    for (let d = p.desde; d <= p.hasta; d = sumarDias(d, 1)) porDia.set(d, 0);
    for (const x of out) porDia.set(x.fecha, r2((porDia.get(x.fecha) ?? 0) + x.total));
    const porProveedor = new Map<string, { total: number; documentos: number }>();
    for (const x of out) {
      const a = porProveedor.get(x.proveedor) ?? { total: 0, documentos: 0 };
      porProveedor.set(x.proveedor, { total: r2(a.total + x.total), documentos: a.documentos + 1 });
    }
    const proveedores = [...porProveedor.entries()].sort((a, b) => b[1].total - a[1].total);
    const total = suma('total');
    return {
      columnas: [
        c('Fecha', 'fecha', 'fecha'), c('Documento', 'documento'), c('Tipo', 'tipo'), c('Proveedor', 'proveedor'), c('RUC / Doc.', 'ruc'), c('Moneda', 'moneda'),
        c('T. cambio', 'tipoCambio', 'numero'), c('Base S/', 'base', 'moneda'), c('IGV S/', 'igv', 'moneda'), c('Total S/', 'total', 'moneda'),
      ],
      filas: out,
      totales: { fecha: 'Total', base: suma('base'), igv: suma('igv'), total },
      tarjetas: [
        { etiqueta: 'Total comprado', valor: total, tipo: 'moneda' as const },
        { etiqueta: 'Documentos', valor: out.length, tipo: 'numero' as const },
        { etiqueta: 'IGV de compras (crédito fiscal)', valor: suma('igv'), tipo: 'moneda' as const },
        { etiqueta: 'Proveedores', valor: porProveedor.size, tipo: 'numero' as const },
      ],
      series: [{ nombre: 'Compras por día', tipo: 'moneda' as const, puntos: [...porDia.entries()].map(([x, y]) => ({ x, y })) }],
      secciones: [{
        titulo: 'Por proveedor',
        columnas: [c('Proveedor', 'proveedor'), c('Documentos', 'documentos', 'numero'), c('Total S/', 'total', 'moneda')],
        filas: proveedores.map(([proveedor, v]) => ({ proveedor, documentos: v.documentos, total: v.total })),
        totales: { proveedor: 'Total', documentos: out.length, total },
      }],
    };
  }

  private async comprasDetalle(p: P) {
    const filas = await this.prisma.compra_detalle.findMany({
      where: { compra: this.whereCompras(p) },
      orderBy: [{ compra: { fecha_emision: 'asc' } }, { compra_id: 'asc' }, { id: 'asc' }],
      include: {
        compra: { select: { serie: true, numero: true, fecha_emision: true, tipo_cambio: true, moneda: { select: { codigo_iso: true } }, proveedor: { select: { razon_social: true } } } },
        producto: { select: { codigo: true, nombre: true, categoria: { select: { nombre: true } } } },
        tipo_afectacion_igv: { select: { descripcion: true } },
      },
    });
    const out = filas.map((d) => {
      const tc = d.compra.moneda.codigo_iso === 'PEN' ? 1 : num(d.compra.tipo_cambio);
      return {
        fecha: d.compra.fecha_emision.toISOString().slice(0, 10),
        documento: `${d.compra.serie}-${d.compra.numero}`,
        proveedor: d.compra.proveedor.razon_social,
        codigo: d.producto.codigo,
        producto: d.producto.nombre,
        categoria: d.producto.categoria.nombre,
        afectacion: d.tipo_afectacion_igv.descripcion,
        cantidad: num(d.cantidad),
        costo: Math.round(num(d.costo_unitario) * tc * 10_000) / 10_000,
        base: r2(num(d.subtotal) * tc),
        igv: r2(num(d.igv) * tc),
        total: r2((num(d.subtotal) + num(d.igv)) * tc),
      };
    });
    const porCategoria = new Map<string, number>();
    for (const x of out) porCategoria.set(x.categoria, r2((porCategoria.get(x.categoria) ?? 0) + x.total));
    return {
      columnas: [
        c('Fecha', 'fecha', 'fecha'), c('Documento', 'documento'), c('Proveedor', 'proveedor'), c('Código', 'codigo'), c('Producto', 'producto'), c('Categoría', 'categoria'),
        c('Afectación', 'afectacion'), c('Cantidad', 'cantidad', 'numero'), c('Costo unit. S/', 'costo', 'moneda'), c('Base S/', 'base', 'moneda'), c('IGV S/', 'igv', 'moneda'), c('Total S/', 'total', 'moneda'),
      ],
      filas: out,
      totales: { fecha: 'Total', base: r2(out.reduce((s, x) => s + x.base, 0)), igv: r2(out.reduce((s, x) => s + x.igv, 0)), total: r2(out.reduce((s, x) => s + x.total, 0)) },
      series: [{ nombre: 'Compras por categoría', tipo: 'moneda' as const, puntos: [...porCategoria.entries()].map(([x, y]) => ({ x, y })) }],
    };
  }

  // ── Registro de ventas (formato 14.1) ───────────────────────────

  /**
   * Registro de ventas e ingresos de toda la empresa (es por RUC, no por sucursal), con las columnas del formato 14.1.
   * Con el SIRE, SUNAT arma la propuesta a partir de los comprobantes electrónicos enviados: este registro sirve para
   * cuadrarla antes de aceptarla. Los comprobantes internos no van; los anulados van con importes en cero; las notas
   * de crédito, en negativo y con el comprobante que modifican.
   */
  private async registroVentas({ sucursalId, desde, hasta }: P) {
    const { empresa_id } = await this.prisma.sucursal.findUniqueOrThrow({ where: { id: sucursalId }, select: { empresa_id: true } });
    const filas = await this.prisma.comprobante.findMany({
      where: {
        sucursal: { empresa_id },
        fecha_emision: { gte: new Date(`${desde}T00:00:00Z`), lte: new Date(`${hasta}T00:00:00Z`) },
        estado_sunat: { not: 'RECHAZADO' },
        tipo_comprobante: { envia_sunat: true, codigo_sunat: { not: null } },
      },
      orderBy: [{ fecha_emision: 'asc' }, { serie: 'asc' }, { numero: 'asc' }],
      include: {
        tipo_comprobante: { select: { codigo: true, codigo_sunat: true } },
        moneda: { select: { codigo_iso: true } },
        sucursal: { select: { codigo_establecimiento: true } },
        comprobante_ref: { select: { serie: true, numero: true, fecha_emision: true, tipo_comprobante: { select: { codigo_sunat: true } } } },
      },
    });
    const out = filas.map((x, i) => {
      const anulado = x.estado_sunat === 'ANULADO';
      const s = anulado ? 0 : x.tipo_comprobante.codigo === 'NOTA_CREDITO' ? -1 : 1;
      const f = x.fecha_emision.toISOString().slice(0, 10);
      return {
        periodo: `${f.slice(0, 4)}${f.slice(5, 7)}00`,
        correlativo: i + 1,
        fecha: f,
        vencimiento: x.fecha_vencimiento?.toISOString().slice(0, 10) ?? null,
        tipoCp: x.tipo_comprobante.codigo_sunat!,
        serie: x.serie,
        numero: x.numero,
        tipoDoc: x.cliente_tipo_doc,
        numDoc: x.cliente_num_doc,
        cliente: x.cliente_nombre,
        exportacion: s * num(x.total_exportacion),
        gravada: s * r2(num(x.total_gravada) + num(x.descuento_global)),
        descuentoBase: s * num(x.descuento_global),
        igv: s * r2(num(x.total_igv) + num(x.descuento_igv)),
        descuentoIgv: s * num(x.descuento_igv),
        exonerada: s * num(x.total_exonerada),
        inafecta: s * num(x.total_inafecta),
        icbper: s * num(x.total_icbper),
        total: s * num(x.total),
        moneda: x.moneda.codigo_iso,
        tipoCambio: num(x.tipo_cambio),
        refFecha: x.comprobante_ref?.fecha_emision.toISOString().slice(0, 10) ?? null,
        refTipo: x.comprobante_ref?.tipo_comprobante.codigo_sunat ?? null,
        refSerie: x.comprobante_ref?.serie ?? null,
        refNumero: x.comprobante_ref?.numero ?? null,
        establecimiento: x.sucursal.codigo_establecimiento,
        estado: anulado ? 'Anulado' : x.estado_sunat === 'ACEPTADO' ? 'Aceptado' : 'Por enviar a SUNAT',
      };
    });
    const suma = (k: 'exportacion' | 'gravada' | 'descuentoBase' | 'igv' | 'descuentoIgv' | 'exonerada' | 'inafecta' | 'icbper' | 'total') => r2(out.reduce((acc, x) => acc + x[k], 0));
    const pendientes = out.filter((x) => x.estado === 'Por enviar a SUNAT').length;
    return {
      filtros: [{ etiqueta: 'Alcance', valor: 'Toda la empresa (RUC)' }],
      columnas: [
        c('Periodo', 'periodo'), c('Correlativo', 'correlativo', 'numero'), c('Fecha emisión', 'fecha', 'fecha'), c('Vencimiento', 'vencimiento', 'fecha'),
        c('Tipo CP', 'tipoCp'), c('Serie', 'serie'), c('Número', 'numero', 'numero'), c('Tipo doc.', 'tipoDoc'), c('Nº doc.', 'numDoc'), c('Cliente', 'cliente'),
        c('Exportación', 'exportacion', 'moneda'), c('Base gravada', 'gravada', 'moneda'), c('Dscto. base', 'descuentoBase', 'moneda'), c('IGV', 'igv', 'moneda'), c('Dscto. IGV', 'descuentoIgv', 'moneda'),
        c('Exonerada', 'exonerada', 'moneda'), c('Inafecta', 'inafecta', 'moneda'), c('ICBPER', 'icbper', 'moneda'), c('Total', 'total', 'moneda'),
        c('Moneda', 'moneda'), c('T. cambio', 'tipoCambio', 'numero'),
        c('Ref. fecha', 'refFecha', 'fecha'), c('Ref. tipo', 'refTipo'), c('Ref. serie', 'refSerie'), c('Ref. número', 'refNumero', 'numero'),
        c('Establecimiento', 'establecimiento'), c('Estado', 'estado'),
      ],
      filas: out,
      totales: {
        periodo: 'Total', exportacion: suma('exportacion'), gravada: suma('gravada'), descuentoBase: suma('descuentoBase'), igv: suma('igv'), descuentoIgv: suma('descuentoIgv'),
        exonerada: suma('exonerada'), inafecta: suma('inafecta'), icbper: suma('icbper'), total: suma('total'),
      },
      tarjetas: [
        { etiqueta: 'Base imponible neta', valor: r2(suma('gravada') - suma('descuentoBase')), tipo: 'moneda' as const },
        { etiqueta: 'IGV neto', valor: r2(suma('igv') - suma('descuentoIgv')), tipo: 'moneda' as const },
        { etiqueta: 'Exportación', valor: suma('exportacion'), tipo: 'moneda' as const },
        { etiqueta: 'Por enviar a SUNAT', valor: pendientes, tipo: 'numero' as const },
      ],
    };
  }

  // ── Estadístico comparativo (RF-REP-06, 07) ─────────────────────

  private async estadistico({ sucursalId, desde, hasta }: P) {
    const ant = periodoAnterior(desde, hasta);
    const [act, pre, canales, tipos, turnos] = await Promise.all([
      this.estadiasIndicador(sucursalId, desde, hasta),
      this.estadiasIndicador(sucursalId, ant.desde, ant.hasta),
      this.prisma.canal_venta.findMany({ select: { id: true, nombre: true } }),
      this.prisma.tipo_habitacion.findMany({ select: { id: true, nombre: true } }),
      this.prisma.turno.findMany({ select: { id: true, nombre: true } }),
    ]);
    const agrupar = (lista: typeof act.ingresadas, clave: 'canalId' | 'tipoId' | 'turnoId') => {
      const m = new Map<number, { n: number; cent: number }>();
      for (const e of lista) {
        const x = m.get(e[clave]) ?? { n: 0, cent: 0 };
        m.set(e[clave], { n: x.n + 1, cent: x.cent + e.ingresoCentimos });
      }
      return m;
    };
    const seccion = (titulo: string, clave: 'canalId' | 'tipoId' | 'turnoId', nombres: Array<{ id: number; nombre: string }>) => {
      const a = agrupar(act.ingresadas, clave);
      const b = agrupar(pre.ingresadas, clave);
      const ids = [...new Set([...a.keys(), ...b.keys()])];
      const filas = ids
        .map((id) => {
          const x = a.get(id) ?? { n: 0, cent: 0 };
          const y = b.get(id) ?? { n: 0, cent: 0 };
          return {
            nombre: nombres.find((z) => z.id === id)?.nombre ?? String(id),
            estadias: x.n,
            estadiasAnt: y.n,
            ingreso: x.cent / 100,
            ingresoAnt: y.cent / 100,
            variacion: variacion(x.cent, y.cent),
          };
        })
        .sort((m, n) => n.ingreso - m.ingreso);
      const tot = (k: 'estadias' | 'estadiasAnt' | 'ingreso' | 'ingresoAnt') => r2(filas.reduce((s, f) => s + f[k], 0));
      return {
        titulo,
        columnas: [c(titulo.replace('Por ', ''), 'nombre'), c('Estadías', 'estadias', 'numero'), c('Estadías antes', 'estadiasAnt', 'numero'), c('Ingreso', 'ingreso', 'moneda'), c('Ingreso antes', 'ingresoAnt', 'moneda'), c('Variación', 'variacion', 'porcentaje')],
        filas,
        totales: { nombre: 'Total', estadias: tot('estadias'), estadiasAnt: tot('estadiasAnt'), ingreso: tot('ingreso'), ingresoAnt: tot('ingresoAnt'), variacion: variacion(tot('ingreso'), tot('ingresoAnt')) } as Record<string, Valor>,
      };
    };
    const porCanal = seccion('Por canal', 'canalId', canales);
    const porTipo = seccion('Por tipo de habitación', 'tipoId', tipos);
    const porTurno = seccion('Por turno', 'turnoId', turnos);
    const ingresoAct = porCanal.totales.ingreso as number;
    const ingresoAnt = porCanal.totales.ingresoAnt as number;
    const nAct = act.ingresadas.length;
    const nAnt = pre.ingresadas.length;
    const diario = (lista: typeof act.ingresadas, d0: string, d1: string) => {
      const m = new Map<string, number>();
      for (let d = d0; d <= d1; d = sumarDias(d, 1)) m.set(d, 0);
      for (const e of lista) {
        const d = diaLima(e.inicio);
        if (m.has(d)) m.set(d, r2((m.get(d) ?? 0) + e.ingresoCentimos / 100));
      }
      return [...m.values()];
    };
    const dAct = diario(act.ingresadas, desde, hasta);
    const dAnt = diario(pre.ingresadas, ant.desde, ant.hasta);
    return {
      filtros: [{ etiqueta: 'Comparado con', valor: `${ant.desde} a ${ant.hasta}` }],
      columnas: porCanal.columnas,
      filas: porCanal.filas,
      totales: porCanal.totales,
      secciones: [porTipo, porTurno],
      tarjetas: [
        { etiqueta: 'Ingreso de hospedaje', valor: ingresoAct, tipo: 'moneda' as const, variacion: variacion(ingresoAct, ingresoAnt) },
        { etiqueta: 'Estadías', valor: nAct, tipo: 'numero' as const, variacion: variacion(nAct, nAnt) },
        { etiqueta: 'Ingreso por estadía', valor: nAct ? r2(ingresoAct / nAct) : 0, tipo: 'moneda' as const, variacion: variacion(nAct ? ingresoAct / nAct : 0, nAnt ? ingresoAnt / nAnt : 0) },
      ],
      series: [
        { nombre: 'Este periodo', tipo: 'moneda' as const, puntos: dAct.map((y, i) => ({ x: `Día ${i + 1}`, y })) },
        { nombre: 'Periodo anterior', tipo: 'moneda' as const, puntos: dAnt.map((y, i) => ({ x: `Día ${i + 1}`, y })) },
        { nombre: 'Ingreso por canal', tipo: 'moneda' as const, puntos: porCanal.filas.map((x) => ({ x: x.nombre, y: x.ingreso })) },
        { nombre: 'Ingreso por tipo de habitación', tipo: 'moneda' as const, puntos: porTipo.filas.map((x) => ({ x: x.nombre, y: x.ingreso })) },
      ],
    };
  }

  // ── Reservas (RF-REP-02) ────────────────────────────────────────

  private async reservas({ sucursalId, desde, hasta, f }: P) {
    const filas = await this.prisma.reserva.findMany({
      where: {
        sucursal_id: sucursalId,
        fecha_entrada: { gte: inicioDiaLima(desde), lt: inicioDiaLima(sumarDias(hasta, 1)) },
        ...(f.canalId && { canal_venta_id: f.canalId }),
        ...(f.estado && { estado: f.estado as Prisma.reservaWhereInput['estado'] }),
      },
      orderBy: { fecha_entrada: 'asc' },
      include: {
        cliente: { select: { nombre_completo: true, razon_social: true } },
        canal_venta: { select: { nombre: true } },
        reserva_habitacion: { where: { estado: 'ACTIVA' }, select: { habitacion: { select: { numero: true } } } },
      },
    });
    const out = filas.map((r) => ({
      codigo: r.codigo,
      llegada: r.fecha_entrada.toISOString(),
      salida: r.fecha_salida.toISOString(),
      titular: nombreCliente(r.cliente),
      habitaciones: r.reserva_habitacion.map((h) => h.habitacion.numero).join(', '),
      canal: r.canal_venta.nombre,
      estado: r.estado,
      total: num(r.monto_total),
      adelanto: num(r.monto_adelanto),
    }));
    const porEstado = new Map<string, number>();
    for (const r of out) porEstado.set(r.estado, (porEstado.get(r.estado) ?? 0) + 1);
    const filtros: Reporte['filtros'] = [];
    if (f.canalId) filtros.push({ etiqueta: 'Canal', valor: (await this.prisma.canal_venta.findUnique({ where: { id: f.canalId } }))?.nombre ?? '' });
    if (f.estado) filtros.push({ etiqueta: 'Estado', valor: f.estado });
    const noShow = porEstado.get('NO_SHOW') ?? 0;
    return {
      filtros,
      columnas: [c('Código', 'codigo'), c('Llegada', 'llegada', 'fechahora'), c('Salida', 'salida', 'fechahora'), c('Titular', 'titular'), c('Habitaciones', 'habitaciones'), c('Canal', 'canal'), c('Estado', 'estado'), c('Total', 'total', 'moneda'), c('Adelanto', 'adelanto', 'moneda')],
      filas: out,
      totales: { codigo: 'Total', total: r2(out.reduce((s, x) => s + x.total, 0)), adelanto: r2(out.reduce((s, x) => s + x.adelanto, 0)) },
      tarjetas: [
        { etiqueta: 'Reservas', valor: out.length, tipo: 'numero' as const },
        { etiqueta: 'Usadas (en curso o finalizadas)', valor: (porEstado.get('EN_CURSO') ?? 0) + (porEstado.get('FINALIZADA') ?? 0), tipo: 'numero' as const },
        { etiqueta: 'No se presentaron', valor: out.length ? Math.round((noShow / out.length) * 1000) / 10 : 0, tipo: 'porcentaje' as const },
        { etiqueta: 'Canceladas', valor: porEstado.get('CANCELADA') ?? 0, tipo: 'numero' as const },
      ],
      series: [{ nombre: 'Reservas por estado', tipo: 'numero' as const, puntos: [...porEstado.entries()].map(([x, y]) => ({ x, y })) }],
    };
  }

  // ── Libro de huéspedes (RF-REP-03) ──────────────────────────────

  private async libro({ sucursalId, desde, hasta, f }: P) {
    const filas = await this.prisma.$queryRaw<
      Array<{ entrada: Date; salida: Date | null; habitacion: string; huesped: string; tipo_doc: string; numero_documento: string; pais_codigo: string; nacionalidad: string; fecha_nacimiento: Date | null; sexo: string | null; procedencia: string | null; destino: string | null; motivo_viaje: string | null; es_titular: number }>
    >`SELECT e.checkin_at AS entrada, e.checkout_at AS salida, h.numero AS habitacion, c.nombre_completo AS huesped, tdi.abreviatura AS tipo_doc,
             c.numero_documento, c.pais_codigo, pa.nombre AS nacionalidad, c.fecha_nacimiento, c.sexo, e.procedencia, e.destino, e.motivo_viaje, ehu.es_titular
        FROM estancia e
        JOIN estancia_huesped ehu ON ehu.estancia_id = e.id
        JOIN cliente c ON c.id = ehu.cliente_id
        JOIN tipo_documento_identidad tdi ON tdi.id = c.tipo_documento_id
        JOIN pais pa ON pa.codigo = c.pais_codigo
        JOIN habitacion h ON h.id = e.habitacion_id
       WHERE e.sucursal_id = ${sucursalId} AND e.estado <> 'ANULADA'
         AND e.checkin_at >= ${inicioDiaLima(desde)} AND e.checkin_at < ${inicioDiaLima(sumarDias(hasta, 1))}
         ${f.soloExtranjeros ? Prisma.sql`AND c.pais_codigo <> 'PE'` : Prisma.empty}
       ORDER BY e.checkin_at, e.id, ehu.es_titular DESC`;
    const out = filas.map((x) => ({
      entrada: x.entrada.toISOString(),
      salida: x.salida ? x.salida.toISOString() : null,
      habitacion: x.habitacion,
      huesped: x.huesped,
      documento: `${x.tipo_doc} ${x.numero_documento}`,
      nacionalidad: x.nacionalidad,
      nacimiento: x.fecha_nacimiento ? x.fecha_nacimiento.toISOString().slice(0, 10) : null,
      sexo: x.sexo,
      procedencia: x.procedencia,
      destino: x.destino,
      motivo: x.motivo_viaje,
      titular: Number(x.es_titular) ? 'Sí' : '',
    }));
    const extranjeros = filas.filter((x) => x.pais_codigo !== 'PE').length;
    return {
      filtros: f.soloExtranjeros ? [{ etiqueta: 'Huéspedes', valor: 'Solo no domiciliados' }] : [],
      columnas: [
        c('Ingreso', 'entrada', 'fechahora'), c('Salida', 'salida', 'fechahora'), c('Hab.', 'habitacion'), c('Huésped', 'huesped'), c('Documento', 'documento'), c('Nacionalidad', 'nacionalidad'),
        c('Nacimiento', 'nacimiento', 'fecha'), c('Sexo', 'sexo'), c('Procedencia', 'procedencia'), c('Destino', 'destino'), c('Motivo', 'motivo'), c('Titular', 'titular'),
      ],
      filas: out,
      tarjetas: [
        { etiqueta: 'Huéspedes registrados', valor: out.length, tipo: 'numero' as const },
        { etiqueta: 'No domiciliados', valor: extranjeros, tipo: 'numero' as const },
      ],
    };
  }

  // ── Liquidación de cajeros (RF-REP-08) ──────────────────────────

  private async liquidacion({ sucursalId, desde, hasta, f }: P) {
    const sesiones = await this.prisma.caja_sesion.findMany({
      where: {
        caja: { sucursal_id: sucursalId },
        fecha_apertura: { gte: inicioDiaLima(desde), lt: inicioDiaLima(sumarDias(hasta, 1)) },
        ...(f.usuarioId && { usuario_id: f.usuarioId }),
      },
      orderBy: { fecha_apertura: 'asc' },
      include: {
        caja: { select: { nombre: true } },
        usuario: { select: { username: true } },
        caja_arqueo: { include: { metodo_pago: { select: { codigo: true } } } },
        caja_movimiento: { include: { metodo_pago: true, concepto_movimiento: { include: { tipo_movimiento: true } } } },
      },
    });
    const filas: Array<Record<string, Valor>> = [];
    for (const s of sesiones) {
      const metodos = new Map<string, { metodo: string; ingresos: number; egresos: number; efectivo: boolean }>();
      for (const m of s.caja_movimiento) {
        const x = metodos.get(m.metodo_pago.codigo) ?? { metodo: m.metodo_pago.descripcion, ingresos: 0, egresos: 0, efectivo: m.metodo_pago.es_efectivo };
        if (m.concepto_movimiento.tipo_movimiento.signo > 0) x.ingresos += num(m.monto);
        else x.egresos += num(m.monto);
        metodos.set(m.metodo_pago.codigo, x);
      }
      if (![...metodos.values()].some((x) => x.efectivo)) metodos.set('EFECTIVO', { metodo: 'Efectivo', ingresos: 0, egresos: 0, efectivo: true });
      for (const [codigo, x] of metodos) {
        const arqueo = s.caja_arqueo.find((a) => a.metodo_pago.codigo === codigo);
        const esperado = x.efectivo ? num(s.monto_cierre_sistema ?? null) || r2(num(s.monto_apertura) + x.ingresos - x.egresos) : r2(x.ingresos - x.egresos);
        const declarado = x.efectivo ? (s.monto_cierre_declarado === null ? null : num(s.monto_cierre_declarado)) : arqueo ? num(arqueo.declarado) : null;
        filas.push({
          sesion: Number(s.id),
          caja: s.caja.nombre,
          cajero: s.usuario.username,
          apertura: s.fecha_apertura.toISOString(),
          cierre: s.fecha_cierre ? s.fecha_cierre.toISOString() : null,
          metodo: x.metodo,
          ingresos: r2(x.ingresos),
          egresos: r2(x.egresos),
          esperado,
          declarado,
          diferencia: declarado === null ? null : r2(declarado - esperado),
        });
      }
    }
    const filtros: Reporte['filtros'] = [];
    if (f.usuarioId) filtros.push({ etiqueta: 'Cajero', valor: (await this.prisma.usuario.findUnique({ where: { id: f.usuarioId } }))?.username ?? '' });
    const total = (k: string) => r2(filas.reduce((s, x) => s + (typeof x[k] === 'number' ? (x[k] as number) : 0), 0));
    return {
      filtros,
      columnas: [
        c('Turno', 'sesion', 'numero'), c('Caja', 'caja'), c('Cajero', 'cajero'), c('Apertura', 'apertura', 'fechahora'), c('Cierre', 'cierre', 'fechahora'), c('Método', 'metodo'),
        c('Ingresos', 'ingresos', 'moneda'), c('Egresos', 'egresos', 'moneda'), c('Esperado', 'esperado', 'moneda'), c('Declarado', 'declarado', 'moneda'), c('Diferencia', 'diferencia', 'moneda'),
      ],
      filas,
      totales: { sesion: 'Total', ingresos: total('ingresos'), egresos: total('egresos'), diferencia: total('diferencia') },
      tarjetas: [
        { etiqueta: 'Turnos de caja', valor: sesiones.length, tipo: 'numero' as const },
        { etiqueta: 'Cobrado', valor: total('ingresos'), tipo: 'moneda' as const },
        { etiqueta: 'Diferencias de arqueo', valor: total('diferencia'), tipo: 'moneda' as const },
      ],
    };
  }

  // ── Comprobantes por estado SUNAT (RF-REP-10) ───────────────────

  private async comprobantesSunat({ sucursalId, desde, hasta }: P) {
    const where = { sucursal_id: sucursalId, fecha_emision: { gte: new Date(`${desde}T00:00:00Z`), lte: new Date(`${hasta}T00:00:00Z`) } };
    const [grupos, pendientes] = await Promise.all([
      this.prisma.comprobante.groupBy({ by: ['estado_sunat'], where, _count: { _all: true }, _sum: { total: true } }),
      this.prisma.comprobante.findMany({
        where: { ...where, estado_sunat: { in: ['PENDIENTE', 'ENVIADO', 'OBSERVADO', 'RECHAZADO', 'POR_ANULAR'] } },
        orderBy: [{ fecha_emision: 'asc' }, { id: 'asc' }],
        include: { tipo_comprobante: { select: { descripcion: true } } },
      }),
    ]);
    return {
      columnas: [c('Fecha', 'fecha', 'fecha'), c('Documento', 'documento'), c('Tipo', 'tipo'), c('Cliente', 'cliente'), c('Total', 'total', 'moneda'), c('Estado', 'estado'), c('Código SUNAT', 'codigo'), c('Detalle', 'detalle')],
      filas: pendientes.map((x) => ({
        fecha: x.fecha_emision.toISOString().slice(0, 10),
        documento: `${x.serie}-${String(x.numero).padStart(8, '0')}`,
        tipo: x.tipo_comprobante.descripcion,
        cliente: x.cliente_nombre,
        total: num(x.total),
        estado: x.estado_sunat,
        codigo: x.cdr_codigo,
        detalle: x.cdr_descripcion,
      })),
      totales: { fecha: 'Total', total: r2(pendientes.reduce((s, x) => s + num(x.total), 0)) },
      tarjetas: grupos.map((g) => ({ etiqueta: g.estado_sunat, valor: g._count._all, tipo: 'numero' as const })),
      secciones: [
        {
          titulo: 'Resumen por estado',
          columnas: [c('Estado', 'estado'), c('Comprobantes', 'cantidad', 'numero'), c('Importe', 'importe', 'moneda')],
          filas: grupos.map((g) => ({ estado: g.estado_sunat, cantidad: g._count._all, importe: num(g._sum.total) })),
        },
      ],
    };
  }

  // ── Estado de habitaciones (RF-REP-01) ──────────────────────────

  private async estadoHabitaciones({ sucursalId }: P) {
    const habs = await this.prisma.habitacion.findMany({
      where: { sucursal_id: sucursalId, activo: true },
      orderBy: [{ piso: { numero: 'asc' } }, { numero: 'asc' }],
      include: {
        piso: { select: { nombre: true } },
        tipo_habitacion: { select: { nombre: true } },
        estado_habitacion: { select: { codigo: true, descripcion: true } },
        habitacion_estado_historial: { orderBy: { fecha_hora: 'desc' }, take: 1, select: { fecha_hora: true } },
        estancia: {
          where: { estado: 'ACTIVA' },
          take: 1,
          select: { checkout_previsto: true, estancia_huesped: { where: { es_titular: true }, select: { cliente: { select: { nombre_completo: true } } } } },
        },
      },
    });
    const filas = habs.map((h) => ({
      piso: h.piso.nombre,
      habitacion: h.numero,
      tipo: h.tipo_habitacion.nombre,
      estado: h.estado_habitacion.descripcion,
      desde: h.habitacion_estado_historial[0]?.fecha_hora.toISOString() ?? null,
      huesped: h.estancia[0]?.estancia_huesped[0]?.cliente.nombre_completo ?? null,
      salida: h.estancia[0]?.checkout_previsto.toISOString() ?? null,
    }));
    const porEstado = new Map<string, number>();
    for (const f of filas) porEstado.set(f.estado, (porEstado.get(f.estado) ?? 0) + 1);
    return {
      columnas: [c('Piso', 'piso'), c('Habitación', 'habitacion'), c('Tipo', 'tipo'), c('Estado', 'estado'), c('Desde', 'desde', 'fechahora'), c('Huésped', 'huesped'), c('Salida prevista', 'salida', 'fechahora')],
      filas,
      tarjetas: [...porEstado.entries()].map(([etiqueta, valor]) => ({ etiqueta, valor, tipo: 'numero' as const })),
      series: [{ nombre: 'Habitaciones por estado', tipo: 'numero' as const, puntos: [...porEstado.entries()].map(([x, y]) => ({ x, y })) }],
    };
  }
}

interface P {
  sucursalId: number;
  desde: string;
  hasta: string;
  f: FiltrosReporte;
}
