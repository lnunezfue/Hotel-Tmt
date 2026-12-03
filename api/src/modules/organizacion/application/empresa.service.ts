import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { UsuarioSesion } from '../../../common/usuario-actual.decorator';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/application/auditoria.service';
import { hoyLima } from '../../hospedaje/domain/tarifa';
import {
  estadoCertificado, opcional, ReglaEmpresaError, texto, validarCertificado, validarCodigoEstablecimiento, validarEmail, validarInactividad, validarTipoCambio, validarUbigeo,
} from '../domain/empresa';

type Tx = Prisma.TransactionClient;
const fecha = (d: Date) => d.toISOString().slice(0, 10);
const aFecha = (iso: string) => new Date(`${iso}T00:00:00Z`);

export interface UbigeoNuevo { codigo: string; departamento?: string; provincia?: string; distrito?: string }
export interface DatosEmpresa {
  razonSocial?: string; nombreComercial?: string | null; direccionFiscal?: string; ubigeo?: UbigeoNuevo; telefono?: string | null; email?: string | null;
  sunatEntorno?: 'BETA' | 'PRODUCCION'; inactividadMin?: number;
}
export interface DatosSucursal {
  nombre: string; codigoEstablecimiento: string; tipo: 'HOTEL' | 'HOSTAL' | 'APART'; direccion: string; ubigeo: UbigeoNuevo; telefono?: string | null; activo?: boolean;
}

function traducir(e: unknown, duplicado = 'Ya existe'): never {
  if (e instanceof ReglaEmpresaError) throw new BadRequestException(e.message);
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(duplicado);
  throw e;
}

/**
 * Empresa emisora y sus sucursales (RF-SEG-01, RF-SEG-02), vigencia del certificado digital (RF-SEG-07) y tipo de
 * cambio diario. El archivo del certificado y su clave quedan del lado del proveedor de facturación (fase F3, RNF-17):
 * aquí se registra su vigencia para alertar a tiempo.
 */
@Injectable()
export class EmpresaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** Ubigeo del catálogo INEI; si aún no está cargado, se registra con sus nombres. */
  private async ubigeo(tx: Tx, u: UbigeoNuevo): Promise<string> {
    const codigo = validarUbigeo(u.codigo);
    if (await tx.ubigeo.findUnique({ where: { codigo } })) return codigo;
    if (!u.departamento?.trim() || !u.provincia?.trim() || !u.distrito?.trim()) {
      throw new ReglaEmpresaError(`El ubigeo ${codigo} no está en el catálogo: indica departamento, provincia y distrito`);
    }
    const nombre = (v: string, campo: string) => texto(v, campo, 2, 80).toUpperCase();
    await tx.ubigeo.create({ data: { codigo, departamento: nombre(u.departamento, 'el departamento'), provincia: nombre(u.provincia, 'la provincia'), distrito: nombre(u.distrito, 'el distrito') } });
    return codigo;
  }

  private vistaEmpresa(e: Prisma.empresaGetPayload<{ include: { ubigeo: true } }>) {
    return {
      ruc: e.ruc, razonSocial: e.razon_social, nombreComercial: e.nombre_comercial, direccionFiscal: e.direccion_fiscal,
      ubigeo: { codigo: e.ubigeo_codigo, departamento: e.ubigeo.departamento, provincia: e.ubigeo.provincia, distrito: e.ubigeo.distrito },
      telefono: e.telefono, email: e.email, sunatEntorno: e.sunat_entorno, igv: e.igv_porcentaje.toFixed(2), inactividadMin: e.sesion_inactividad_min,
      // Las credenciales nunca salen del servidor (RNF-17): solo si están configuradas
      claveSolConfigurada: !!e.sunat_clave_sol?.length, usuarioSol: e.sunat_usuario_sol, proveedor: e.ose_proveedor,
    };
  }

  async empresa(empresaId: number) {
    return this.vistaEmpresa(await this.prisma.empresa.findUniqueOrThrow({ where: { id: empresaId }, include: { ubigeo: true } }));
  }

  /** El RUC no se cambia: identifica al emisor de todo lo ya emitido. */
  async editarEmpresa(actor: UsuarioSesion, d: DatosEmpresa) {
    try {
      const antes = await this.prisma.empresa.findUniqueOrThrow({ where: { id: actor.empresaId }, include: { ubigeo: true } });
      const r = await this.prisma.$transaction(async (tx) => {
        const data: Prisma.empresaUncheckedUpdateInput = {};
        if (d.razonSocial !== undefined) data.razon_social = texto(d.razonSocial, 'la razón social', 3, 200).toUpperCase();
        if (d.nombreComercial !== undefined) data.nombre_comercial = opcional(d.nombreComercial, 200);
        if (d.direccionFiscal !== undefined) data.direccion_fiscal = texto(d.direccionFiscal, 'el domicilio fiscal', 5, 250);
        if (d.ubigeo !== undefined) data.ubigeo_codigo = await this.ubigeo(tx, d.ubigeo);
        if (d.telefono !== undefined) data.telefono = opcional(d.telefono, 20);
        if (d.email !== undefined) data.email = validarEmail(d.email);
        if (d.inactividadMin !== undefined) data.sesion_inactividad_min = validarInactividad(d.inactividadMin);
        if (d.sunatEntorno !== undefined && d.sunatEntorno !== antes.sunat_entorno) {
          // Pasar a producción es emitir comprobantes con valor tributario: exige un certificado vigente registrado
          if (d.sunatEntorno === 'PRODUCCION' && !(await tx.certificado_digital.findFirst({ where: { empresa_id: actor.empresaId, es_vigente: true, fecha_vencimiento: { gte: aFecha(hoyLima()) } } }))) {
            throw new ReglaEmpresaError('Para pasar a producción registra primero un certificado digital vigente');
          }
          data.sunat_entorno = d.sunatEntorno;
        }
        const e = await tx.empresa.update({ where: { id: actor.empresaId }, data, include: { ubigeo: true } });
        await this.auditoria.registrar(tx, { accion: 'empresa.editar', tabla: 'empresa', registroId: e.id, antes: this.vistaEmpresa(antes), despues: this.vistaEmpresa(e) });
        return e;
      });
      return this.vistaEmpresa(r);
    } catch (e) {
      traducir(e);
    }
  }

  // ── Sucursales ────────────────────────────────────────────────

  private vistaSucursal(s: Prisma.sucursalGetPayload<{ include: { ubigeo: true } }>) {
    return {
      id: s.id, nombre: s.nombre, codigoEstablecimiento: s.codigo_establecimiento, tipo: s.tipo, direccion: s.direccion, telefono: s.telefono, activo: s.activo,
      ubigeo: { codigo: s.ubigeo_codigo, departamento: s.ubigeo.departamento, provincia: s.ubigeo.provincia, distrito: s.ubigeo.distrito },
    };
  }

  async sucursales(empresaId: number) {
    const ss = await this.prisma.sucursal.findMany({ where: { empresa_id: empresaId }, include: { ubigeo: true }, orderBy: { id: 'asc' } });
    return ss.map((s) => this.vistaSucursal(s));
  }

  async ubigeos(q: string) {
    const t = q.trim();
    const filas = await this.prisma.ubigeo.findMany({
      where: t ? (/^\d+$/.test(t) ? { codigo: { startsWith: t } } : { OR: [{ distrito: { contains: t } }, { provincia: { contains: t } }] }) : {},
      orderBy: { codigo: 'asc' }, take: 30,
    });
    return filas;
  }

  /** Nueva sucursal: quien la crea queda asignado a ella (las demás asignaciones, en «Usuarios»). */
  async crearSucursal(actor: UsuarioSesion, d: DatosSucursal) {
    try {
      const s = await this.prisma.$transaction(async (tx) => {
        const s = await tx.sucursal.create({
          data: {
            empresa_id: actor.empresaId, nombre: texto(d.nombre, 'el nombre', 3, 120), codigo_establecimiento: validarCodigoEstablecimiento(d.codigoEstablecimiento), tipo: d.tipo,
            direccion: texto(d.direccion, 'la dirección', 5, 250), ubigeo_codigo: await this.ubigeo(tx, d.ubigeo), telefono: opcional(d.telefono, 20) ?? null,
          },
          include: { ubigeo: true },
        });
        await tx.usuario_sucursal.create({ data: { usuario_id: actor.sub, sucursal_id: s.id } });
        await this.auditoria.registrar(tx, { accion: 'sucursal.crear', tabla: 'sucursal', registroId: s.id, despues: this.vistaSucursal(s) });
        return s;
      });
      return this.vistaSucursal(s);
    } catch (e) {
      traducir(e, 'Ya hay una sucursal con ese código de establecimiento');
    }
  }

  async editarSucursal(actor: UsuarioSesion, id: number, d: Partial<DatosSucursal>) {
    const antes = await this.prisma.sucursal.findFirst({ where: { id, empresa_id: actor.empresaId }, include: { ubigeo: true } });
    if (!antes) throw new NotFoundException('La sucursal no existe');
    try {
      const s = await this.prisma.$transaction(async (tx) => {
        const data: Prisma.sucursalUncheckedUpdateInput = {};
        if (d.nombre !== undefined) data.nombre = texto(d.nombre, 'el nombre', 3, 120);
        if (d.codigoEstablecimiento !== undefined && d.codigoEstablecimiento !== antes.codigo_establecimiento) {
          // Los comprobantes emitidos citan el establecimiento: no se cambia una vez que hay ventas
          if (await tx.comprobante.count({ where: { sucursal_id: id } })) throw new ReglaEmpresaError('La sucursal ya emitió comprobantes: su código de establecimiento no se cambia');
          data.codigo_establecimiento = validarCodigoEstablecimiento(d.codigoEstablecimiento);
        }
        if (d.tipo !== undefined) data.tipo = d.tipo;
        if (d.direccion !== undefined) data.direccion = texto(d.direccion, 'la dirección', 5, 250);
        if (d.ubigeo !== undefined) data.ubigeo_codigo = await this.ubigeo(tx, d.ubigeo);
        if (d.telefono !== undefined) data.telefono = opcional(d.telefono, 20);
        if (d.activo === false && antes.activo) {
          const [activas, estancias, cajas] = await Promise.all([
            tx.sucursal.count({ where: { empresa_id: actor.empresaId, activo: true } }),
            tx.estancia.count({ where: { sucursal_id: id, estado: 'ACTIVA' } }),
            tx.caja_sesion.count({ where: { caja: { sucursal_id: id }, fecha_cierre: null } }),
          ]);
          if (activas <= 1) throw new ReglaEmpresaError('Es la única sucursal activa');
          if (estancias) throw new ReglaEmpresaError(`Tiene ${estancias} ${estancias === 1 ? 'estadía en curso' : 'estadías en curso'}: ciérralas antes de desactivarla`);
          if (cajas) throw new ReglaEmpresaError('Tiene una caja abierta: ciérrala antes de desactivarla');
        }
        if (d.activo !== undefined) data.activo = d.activo;
        const s = await tx.sucursal.update({ where: { id }, data, include: { ubigeo: true } });
        await this.auditoria.registrar(tx, { accion: 'sucursal.editar', tabla: 'sucursal', registroId: id, antes: this.vistaSucursal(antes), despues: this.vistaSucursal(s) });
        return s;
      });
      return this.vistaSucursal(s);
    } catch (e) {
      traducir(e, 'Ya hay una sucursal con ese código de establecimiento');
    }
  }

  // ── Certificado digital (RF-SEG-07) ───────────────────────────

  async certificados(empresaId: number) {
    const hoy = hoyLima();
    const cs = await this.prisma.certificado_digital.findMany({ where: { empresa_id: empresaId }, orderBy: [{ es_vigente: 'desc' }, { fecha_vencimiento: 'desc' }] });
    return cs.map((c) => ({
      id: c.id, alias: c.alias, numeroSerie: c.numero_serie, emisor: c.emisor, fechaEmision: fecha(c.fecha_emision), fechaVencimiento: fecha(c.fecha_vencimiento), enUso: c.es_vigente,
      ...estadoCertificado(fecha(c.fecha_vencimiento), hoy),
    }));
  }

  /** La alerta que ve administración: el certificado en uso vence en 30 días o menos (o ya venció, o no hay). */
  async alertaCertificado(empresaId: number) {
    const [e, enUso] = await Promise.all([
      this.prisma.empresa.findUniqueOrThrow({ where: { id: empresaId }, select: { sunat_entorno: true } }),
      this.prisma.certificado_digital.findFirst({ where: { empresa_id: empresaId, es_vigente: true }, orderBy: { fecha_vencimiento: 'desc' } }),
    ]);
    if (!enUso) return { alerta: e.sunat_entorno === 'PRODUCCION', estado: 'SIN_CERTIFICADO' as const, dias: null, vence: null };
    const est = estadoCertificado(fecha(enUso.fecha_vencimiento), hoyLima());
    return { alerta: est.estado !== 'VIGENTE', estado: est.estado, dias: est.dias, vence: fecha(enUso.fecha_vencimiento) };
  }

  /** Registrar un certificado lo deja en uso: el anterior queda como histórico. */
  async registrarCertificado(actor: UsuarioSesion, d: { alias: string; numeroSerie?: string | null; emisor?: string | null; fechaEmision: string; fechaVencimiento: string }) {
    try {
      const v = validarCertificado(d, hoyLima());
      const c = await this.prisma.$transaction(async (tx) => {
        await tx.certificado_digital.updateMany({ where: { empresa_id: actor.empresaId, es_vigente: true }, data: { es_vigente: false } });
        const c = await tx.certificado_digital.create({
          data: {
            empresa_id: actor.empresaId, alias: v.alias, numero_serie: v.numeroSerie, emisor: v.emisor, fecha_emision: aFecha(d.fechaEmision), fecha_vencimiento: aFecha(d.fechaVencimiento),
            // El archivo .pfx y su clave los custodia el proveedor de facturación (fase F3): aquí no se guardan
            archivo_ruta: '', clave_cifrada: Buffer.alloc(0),
          },
        });
        await this.auditoria.registrar(tx, { accion: 'certificado.registrar', tabla: 'certificado_digital', registroId: c.id, despues: { alias: v.alias, vence: d.fechaVencimiento } });
        return c;
      });
      return (await this.certificados(actor.empresaId)).find((x) => x.id === c.id)!;
    } catch (e) {
      traducir(e);
    }
  }

  // ── Tipo de cambio (USD) ──────────────────────────────────────

  async tiposDeCambio(desde: string, hasta: string) {
    const usd = await this.prisma.moneda.findUniqueOrThrow({ where: { codigo_iso: 'USD' } });
    const filas = await this.prisma.tipo_cambio.findMany({ where: { moneda_id: usd.id, fecha: { gte: aFecha(desde), lte: aFecha(hasta) } }, orderBy: { fecha: 'desc' } });
    const hoy = await this.prisma.tipo_cambio.findFirst({ where: { moneda_id: usd.id, fecha: { lte: aFecha(hoyLima()) } }, orderBy: { fecha: 'desc' } });
    const vista = (t: { fecha: Date; compra: Prisma.Decimal; venta: Prisma.Decimal }) => ({ fecha: fecha(t.fecha), compra: t.compra.toFixed(4), venta: t.venta.toFixed(4) });
    return { vigente: hoy ? vista(hoy) : null, registrados: filas.map(vista) };
  }

  /** Registra o corrige el tipo de cambio de un día (uno por día). */
  async registrarTipoCambio(actor: UsuarioSesion, d: { fecha: string; compra: number; venta: number }) {
    try {
      const v = validarTipoCambio(d, hoyLima());
      const usd = await this.prisma.moneda.findUniqueOrThrow({ where: { codigo_iso: 'USD' } });
      return await this.prisma.$transaction(async (tx) => {
        const antes = await tx.tipo_cambio.findUnique({ where: { moneda_id_fecha: { moneda_id: usd.id, fecha: aFecha(d.fecha) } } });
        const t = await tx.tipo_cambio.upsert({
          where: { moneda_id_fecha: { moneda_id: usd.id, fecha: aFecha(d.fecha) } },
          create: { moneda_id: usd.id, fecha: aFecha(d.fecha), compra: v.compra, venta: v.venta },
          update: { compra: v.compra, venta: v.venta },
        });
        await this.auditoria.registrar(tx, {
          accion: 'tipo_cambio.registrar', tabla: 'tipo_cambio', registroId: t.id,
          antes: antes ? { compra: antes.compra.toFixed(4), venta: antes.venta.toFixed(4) } : undefined, despues: { fecha: d.fecha, ...v },
        });
        return { fecha: d.fecha, ...v };
      });
    } catch (e) {
      traducir(e);
    }
  }
}
