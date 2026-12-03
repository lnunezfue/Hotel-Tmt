import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Aviso, Campo, Entrada, PanelLateral, Pestanas, Pildora, Selector } from '../components/ui/form';

interface Ubigeo { codigo: string; departamento: string; provincia: string; distrito: string }
interface Empresa {
  ruc: string; razonSocial: string; nombreComercial: string | null; direccionFiscal: string; ubigeo: Ubigeo; telefono: string | null; email: string | null;
  sunatEntorno: 'BETA' | 'PRODUCCION'; igv: string; inactividadMin: number; claveSolConfigurada: boolean; usuarioSol: string | null; proveedor: string | null;
}
type TipoSucursal = 'HOTEL' | 'HOSTAL' | 'APART';
interface Sucursal { id: number; nombre: string; codigoEstablecimiento: string; tipo: TipoSucursal; direccion: string; telefono: string | null; activo: boolean; ubigeo: Ubigeo }
interface Certificado { id: number; alias: string; numeroSerie: string | null; emisor: string | null; fechaEmision: string; fechaVencimiento: string; enUso: boolean; dias: number; estado: 'VIGENTE' | 'POR_VENCER' | 'VENCIDO' }
interface TipoCambio { fecha: string; compra: string; venta: string }

const json = (method: string, cuerpo: unknown) => ({ method, body: JSON.stringify(cuerpo) });
const hoy = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
const fechaCorta = (iso: string) => iso.split('-').reverse().join('/');
const ESTADO_CERT = { VIGENTE: ['Vigente', 'bg-desocupada/10 text-desocupada'], POR_VENCER: ['Por vencer', 'bg-amber-100 text-amber-800'], VENCIDO: ['Vencido', 'bg-red-100 text-red-700'] } as const;

/** Ubigeo INEI: si el código no está en el catálogo, se piden sus nombres para registrarlo. */
function CampoUbigeo({ valor, onCambio }: { valor: { codigo: string; departamento?: string; provincia?: string; distrito?: string }; onCambio: (u: typeof valor) => void }) {
  const codigo = valor.codigo.trim();
  const buscado = useQuery({ queryKey: ['ubigeos', codigo], queryFn: () => api<Ubigeo[]>(`/empresa/ubigeos?q=${codigo}`), enabled: /^\d{6}$/.test(codigo) });
  const encontrado = buscado.data?.find((u) => u.codigo === codigo);
  const nuevo = /^\d{6}$/.test(codigo) && buscado.isSuccess && !encontrado;
  return (
    <div className="flex flex-col gap-2">
      <Campo etiqueta="Ubigeo (INEI)" ayuda={encontrado ? `${encontrado.distrito}, ${encontrado.provincia}, ${encontrado.departamento}` : nuevo ? 'No está en el catálogo: escribe sus nombres para registrarlo' : '6 dígitos, ej. 230101 (Tacna)'}>
        <Entrada inputMode="numeric" maxLength={6} value={valor.codigo} onChange={(e) => onCambio({ codigo: e.target.value.replace(/\D/g, '') })} />
      </Campo>
      {nuevo && (
        <div className="grid grid-cols-3 gap-2">
          <Campo etiqueta="Departamento"><Entrada value={valor.departamento ?? ''} onChange={(e) => onCambio({ ...valor, departamento: e.target.value })} /></Campo>
          <Campo etiqueta="Provincia"><Entrada value={valor.provincia ?? ''} onChange={(e) => onCambio({ ...valor, provincia: e.target.value })} /></Campo>
          <Campo etiqueta="Distrito"><Entrada value={valor.distrito ?? ''} onChange={(e) => onCambio({ ...valor, distrito: e.target.value })} /></Campo>
        </div>
      )}
    </div>
  );
}

function DatosEmpresa({ e, onAviso }: { e: Empresa; onAviso: (m: string) => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    razonSocial: e.razonSocial, nombreComercial: e.nombreComercial ?? '', direccionFiscal: e.direccionFiscal, ubigeo: { codigo: e.ubigeo.codigo } as { codigo: string; departamento?: string; provincia?: string; distrito?: string },
    telefono: e.telefono ?? '', email: e.email ?? '', sunatEntorno: e.sunatEntorno, inactividadMin: String(e.inactividadMin),
  });
  const guardar = useMutation({
    mutationFn: () => api<Empresa>('/empresa', json('PATCH', { ...f, inactividadMin: Number(f.inactividadMin) })),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['empresa'] }); onAviso('Datos de la empresa guardados.'); },
  });
  const set = (k: keyof typeof f) => (ev: { target: { value: string } }) => setF({ ...f, [k]: ev.target.value });
  return (
    <Card className="flex flex-col gap-4 p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Campo etiqueta="RUC" ayuda="No se cambia: identifica al emisor de todo lo ya emitido"><Entrada disabled value={e.ruc} /></Campo>
        <Campo etiqueta="IGV"><Entrada disabled value={`${e.igv} %`} /></Campo>
        <Campo etiqueta="Razón social" className="sm:col-span-2"><Entrada maxLength={200} value={f.razonSocial} onChange={set('razonSocial')} /></Campo>
        <Campo etiqueta="Nombre comercial" className="sm:col-span-2"><Entrada maxLength={200} value={f.nombreComercial} onChange={set('nombreComercial')} /></Campo>
        <Campo etiqueta="Domicilio fiscal" className="sm:col-span-2"><Entrada maxLength={250} value={f.direccionFiscal} onChange={set('direccionFiscal')} /></Campo>
        <div className="sm:col-span-2"><CampoUbigeo valor={f.ubigeo} onCambio={(u) => setF({ ...f, ubigeo: u })} /></div>
        <Campo etiqueta="Teléfono"><Entrada maxLength={20} value={f.telefono} onChange={set('telefono')} /></Campo>
        <Campo etiqueta="Correo"><Entrada type="email" maxLength={120} value={f.email} onChange={set('email')} /></Campo>
        <Campo etiqueta="Entorno SUNAT" ayuda="Producción exige un certificado digital vigente registrado">
          <Selector value={f.sunatEntorno} onChange={set('sunatEntorno')}>
            <option value="BETA">Beta (pruebas)</option>
            <option value="PRODUCCION">Producción</option>
          </Selector>
        </Campo>
        <Campo etiqueta="Cierre de sesión por inactividad (minutos)" ayuda="De 5 a 480"><Entrada type="number" min={5} max={480} value={f.inactividadMin} onChange={set('inactividadMin')} /></Campo>
      </div>
      <p className="text-xs text-tinta-suave">
        Clave SOL: {e.claveSolConfigurada ? `configurada (usuario ${e.usuarioSol ?? '—'})` : 'sin configurar'}. Las credenciales y el envío a SUNAT se configuran con el proveedor de facturación electrónica{e.proveedor ? ` (${e.proveedor})` : ''}; nunca se muestran en pantalla.
      </p>
      {guardar.error && <Aviso>{guardar.error.message}</Aviso>}
      <div><Button variante="primario" disabled={guardar.isPending} onClick={() => guardar.mutate()}>Guardar datos</Button></div>
    </Card>
  );
}

const vacia = { nombre: '', codigoEstablecimiento: '', tipo: 'HOTEL' as TipoSucursal, direccion: '', telefono: '', ubigeo: { codigo: '' } as { codigo: string; departamento?: string; provincia?: string; distrito?: string } };

function FormSucursal({ s, onListo }: { s: Sucursal | null; onListo: (m: string) => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState(s ? { nombre: s.nombre, codigoEstablecimiento: s.codigoEstablecimiento, tipo: s.tipo, direccion: s.direccion, telefono: s.telefono ?? '', ubigeo: { codigo: s.ubigeo.codigo } } : vacia);
  const guardar = useMutation({
    mutationFn: () => (s ? api<Sucursal>(`/empresa/sucursales/${s.id}`, json('PATCH', f)) : api<Sucursal>('/empresa/sucursales', json('POST', f))),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['empresa'] }); qc.invalidateQueries({ queryKey: ['sucursales'] }); onListo(s ? `Sucursal «${r.nombre}» actualizada.` : `Sucursal «${r.nombre}» creada y asignada a tu usuario. Asigna al personal en «Usuarios y roles».`); },
  });
  const set = (k: keyof typeof f) => (ev: { target: { value: string } }) => setF({ ...f, [k]: ev.target.value });
  return (
    <div className="flex flex-col gap-3">
      <Campo etiqueta="Nombre"><Entrada maxLength={120} value={f.nombre} onChange={set('nombre')} /></Campo>
      <div className="grid grid-cols-2 gap-2">
        <Campo etiqueta="Código de establecimiento" ayuda="El anexo ante SUNAT; 0000 es el domicilio fiscal">
          <Entrada inputMode="numeric" maxLength={4} value={f.codigoEstablecimiento} onChange={(e) => setF({ ...f, codigoEstablecimiento: e.target.value.replace(/\D/g, '') })} />
        </Campo>
        <Campo etiqueta="Tipo">
          <Selector value={f.tipo} onChange={set('tipo')}>
            <option value="HOTEL">Hotel</option>
            <option value="HOSTAL">Hostal</option>
            <option value="APART">Apart-hotel</option>
          </Selector>
        </Campo>
      </div>
      <Campo etiqueta="Dirección"><Entrada maxLength={250} value={f.direccion} onChange={set('direccion')} /></Campo>
      <CampoUbigeo valor={f.ubigeo} onCambio={(u) => setF({ ...f, ubigeo: u })} />
      <Campo etiqueta="Teléfono"><Entrada maxLength={20} value={f.telefono} onChange={set('telefono')} /></Campo>
      {guardar.error && <Aviso>{guardar.error.message}</Aviso>}
      <Button variante="primario" disabled={guardar.isPending || f.nombre.trim().length < 3 || f.codigoEstablecimiento.length !== 4 || f.direccion.trim().length < 5 || f.ubigeo.codigo.length !== 6} onClick={() => guardar.mutate()}>
        {s ? 'Guardar cambios' : 'Crear sucursal'}
      </Button>
    </div>
  );
}

function Sucursales({ onAviso }: { onAviso: (m: string) => void }) {
  const qc = useQueryClient();
  const lista = useQuery({ queryKey: ['empresa', 'sucursales'], queryFn: () => api<Sucursal[]>('/empresa/sucursales') });
  const [editando, setEditando] = useState<Sucursal | null | 'nueva'>(null);
  const activar = useMutation({
    mutationFn: (s: Sucursal) => api<Sucursal>(`/empresa/sucursales/${s.id}`, json('PATCH', { activo: !s.activo })),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['empresa'] }); qc.invalidateQueries({ queryKey: ['sucursales'] }); onAviso(`${r.nombre} ${r.activo ? 'activada' : 'desactivada'}.`); },
  });
  return (
    <div className="flex flex-col gap-3">
      {activar.error && <Aviso>{activar.error.message}</Aviso>}
      <Card>
        <ul>
          {lista.data?.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 border-t border-borde px-4 py-3 first:border-t-0">
              <div className="min-w-0 flex-1">
                <div className="font-medium">{s.nombre} <span className="font-mono text-xs text-tinta-suave">· {s.codigoEstablecimiento}</span></div>
                <div className="text-xs text-tinta-suave">{s.direccion} — {s.ubigeo.distrito}, {s.ubigeo.departamento} ({s.ubigeo.codigo})</div>
              </div>
              <Pildora className="bg-fondo text-tinta-suave">{s.tipo === 'APART' ? 'Apart-hotel' : s.tipo === 'HOSTAL' ? 'Hostal' : 'Hotel'}</Pildora>
              <Pildora className={s.activo ? 'bg-desocupada/10 text-desocupada' : 'bg-fondo text-tinta-suave'}>{s.activo ? 'Activa' : 'Inactiva'}</Pildora>
              <Button variante="fantasma" onClick={() => setEditando(s)}>Editar</Button>
              <Button variante="fantasma" disabled={activar.isPending} onClick={() => activar.mutate(s)}>{s.activo ? 'Desactivar' : 'Activar'}</Button>
            </li>
          ))}
        </ul>
      </Card>
      <div><Button variante="primario" onClick={() => setEditando('nueva')}>Nueva sucursal</Button></div>
      <PanelLateral titulo={editando === 'nueva' ? 'Nueva sucursal' : 'Editar sucursal'} abierto={editando !== null} onCerrar={() => setEditando(null)}>
        {editando !== null && <FormSucursal key={editando === 'nueva' ? 'nueva' : editando.id} s={editando === 'nueva' ? null : editando} onListo={(m) => { setEditando(null); onAviso(m); }} />}
      </PanelLateral>
    </div>
  );
}

function Certificados({ onAviso }: { onAviso: (m: string) => void }) {
  const qc = useQueryClient();
  const lista = useQuery({ queryKey: ['empresa', 'certificados'], queryFn: () => api<Certificado[]>('/empresa/certificados') });
  const [f, setF] = useState({ alias: '', numeroSerie: '', emisor: '', fechaEmision: '', fechaVencimiento: '' });
  const registrar = useMutation({
    mutationFn: () => api<Certificado>('/empresa/certificados', json('POST', f)),
    onSuccess: (c) => { qc.invalidateQueries({ queryKey: ['empresa'] }); setF({ alias: '', numeroSerie: '', emisor: '', fechaEmision: '', fechaVencimiento: '' }); onAviso(`Certificado «${c.alias}» registrado y en uso: vence el ${fechaCorta(c.fechaVencimiento)}.`); },
  });
  const set = (k: keyof typeof f) => (ev: { target: { value: string } }) => setF({ ...f, [k]: ev.target.value });
  return (
    <div className="flex flex-col gap-4">
      <Card>
        {lista.data?.length === 0 && <p className="px-4 py-3 text-sm text-tinta-suave">Aún no hay certificados registrados.</p>}
        <ul>
          {lista.data?.map((c) => {
            const [texto, clase] = ESTADO_CERT[c.estado];
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-3 border-t border-borde px-4 py-3 first:border-t-0">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{c.alias}{c.enUso && <span className="ml-2 text-xs font-normal text-acento">en uso</span>}</div>
                  <div className="text-xs text-tinta-suave">{[c.emisor, c.numeroSerie && `Serie ${c.numeroSerie}`].filter(Boolean).join(' · ') || 'Sin datos del emisor'} — del {fechaCorta(c.fechaEmision)} al {fechaCorta(c.fechaVencimiento)}</div>
                </div>
                <Pildora className={clase}>{texto}{c.estado !== 'VENCIDO' ? ` · ${c.dias} ${c.dias === 1 ? 'día' : 'días'}` : ''}</Pildora>
              </li>
            );
          })}
        </ul>
      </Card>
      <Card className="flex flex-col gap-3 p-4">
        <h2 className="font-semibold">Registrar certificado</h2>
        <p className="text-xs text-tinta-suave">Registra la vigencia del certificado digital con que se firman los comprobantes: el sistema avisa a administración desde 30 días antes de que venza. El archivo .pfx y su clave los custodia el proveedor de facturación electrónica, no esta pantalla. El nuevo queda en uso y el anterior pasa al historial.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Campo etiqueta="Nombre" className="sm:col-span-2"><Entrada maxLength={80} placeholder="Ej. Certificado 2027" value={f.alias} onChange={set('alias')} /></Campo>
          <Campo etiqueta="Entidad emisora"><Entrada maxLength={200} value={f.emisor} onChange={set('emisor')} /></Campo>
          <Campo etiqueta="Número de serie"><Entrada maxLength={64} value={f.numeroSerie} onChange={set('numeroSerie')} /></Campo>
          <Campo etiqueta="Emitido el"><Entrada type="date" max={hoy()} value={f.fechaEmision} onChange={set('fechaEmision')} /></Campo>
          <Campo etiqueta="Vence el"><Entrada type="date" min={hoy()} value={f.fechaVencimiento} onChange={set('fechaVencimiento')} /></Campo>
        </div>
        {registrar.error && <Aviso>{registrar.error.message}</Aviso>}
        <div><Button variante="primario" disabled={registrar.isPending || f.alias.trim().length < 3 || !f.fechaEmision || !f.fechaVencimiento} onClick={() => registrar.mutate()}>Registrar certificado</Button></div>
      </Card>
    </div>
  );
}

function TiposDeCambio({ onAviso }: { onAviso: (m: string) => void }) {
  const qc = useQueryClient();
  const datos = useQuery({ queryKey: ['empresa', 'tipos-cambio'], queryFn: () => api<{ vigente: TipoCambio | null; registrados: TipoCambio[] }>('/empresa/tipos-cambio') });
  const [f, setF] = useState({ fecha: hoy(), compra: '', venta: '' });
  const registrar = useMutation({
    mutationFn: () => api<TipoCambio>('/empresa/tipos-cambio', json('POST', { fecha: f.fecha, compra: Number(f.compra), venta: Number(f.venta) })),
    onSuccess: (t) => { qc.invalidateQueries({ queryKey: ['empresa', 'tipos-cambio'] }); setF({ fecha: hoy(), compra: '', venta: '' }); onAviso(`Tipo de cambio del ${fechaCorta(t.fecha)}: compra ${t.compra}, venta ${t.venta}.`); },
  });
  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3 p-4">
        <h2 className="font-semibold">Tipo de cambio del dólar</h2>
        <p className="text-xs text-tinta-suave">
          Uno por día, el publicado por la SBS. Las compras en dólares lo toman para su equivalente en soles (si un día no tiene, se usa el último registrado).
          {datos.data?.vigente ? ` Vigente: compra ${datos.data.vigente.compra}, venta ${datos.data.vigente.venta} (del ${fechaCorta(datos.data.vigente.fecha)}).` : ' Aún no hay ninguno registrado.'}
        </p>
        <div className="grid grid-cols-3 gap-2">
          <Campo etiqueta="Fecha"><Entrada type="date" max={hoy()} value={f.fecha} onChange={(e) => setF({ ...f, fecha: e.target.value })} /></Campo>
          <Campo etiqueta="Compra"><Entrada type="number" min={0} step="0.0001" value={f.compra} onChange={(e) => setF({ ...f, compra: e.target.value })} /></Campo>
          <Campo etiqueta="Venta"><Entrada type="number" min={0} step="0.0001" value={f.venta} onChange={(e) => setF({ ...f, venta: e.target.value })} /></Campo>
        </div>
        {registrar.error && <Aviso>{registrar.error.message}</Aviso>}
        <div><Button variante="primario" disabled={registrar.isPending || !f.fecha || !(Number(f.compra) > 0) || !(Number(f.venta) > 0)} onClick={() => registrar.mutate()}>Guardar tipo de cambio</Button></div>
      </Card>
      <Card>
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-tinta-suave"><tr><th className="px-4 py-2 font-medium">Fecha</th><th className="px-4 py-2 text-right font-medium">Compra</th><th className="px-4 py-2 text-right font-medium">Venta</th></tr></thead>
          <tbody>
            {datos.data?.registrados.map((t) => (
              <tr key={t.fecha} className="border-t border-borde">
                <td className="px-4 py-2">{fechaCorta(t.fecha)}</td>
                <td className="px-4 py-2 text-right font-mono">{t.compra}</td>
                <td className="px-4 py-2 text-right font-mono">{t.venta}</td>
              </tr>
            ))}
            {datos.data?.registrados.length === 0 && <tr><td colSpan={3} className="px-4 py-3 text-tinta-suave">Sin registros en los últimos 30 días.</td></tr>}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

type Vista = 'datos' | 'sucursales' | 'certificado' | 'cambio';

/** Empresa emisora, sucursales, certificado digital y tipo de cambio (RF-SEG-01, RF-SEG-02, RF-SEG-07). */
export function EmpresaPage() {
  const [vista, setVista] = useState<Vista>('datos');
  const [aviso, setAviso] = useState('');
  const empresa = useQuery({ queryKey: ['empresa', 'ficha'], queryFn: () => api<Empresa>('/empresa') });
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <header>
        <div className="text-xs text-tinta-suave">Configuración / Empresa</div>
        <h1 className="text-2xl font-bold">Empresa y sucursales</h1>
        <p className="mt-1 text-sm text-tinta-suave">Los datos del emisor que salen en cada comprobante, los establecimientos donde se atiende, la vigencia del certificado digital y el tipo de cambio del día.</p>
      </header>
      <Pestanas<Vista> opciones={[{ id: 'datos', texto: 'Datos de la empresa' }, { id: 'sucursales', texto: 'Sucursales' }, { id: 'certificado', texto: 'Certificado digital' }, { id: 'cambio', texto: 'Tipo de cambio' }]} valor={vista} onCambio={(v) => { setVista(v); setAviso(''); }} />
      {aviso && <Aviso tipo="ok">{aviso}</Aviso>}
      {empresa.error && <Aviso>{empresa.error.message}</Aviso>}
      {vista === 'datos' && empresa.data && <DatosEmpresa key={JSON.stringify(empresa.data)} e={empresa.data} onAviso={setAviso} />}
      {vista === 'sucursales' && <Sucursales onAviso={setAviso} />}
      {vista === 'certificado' && <Certificados onAviso={setAviso} />}
      {vista === 'cambio' && <TiposDeCambio onAviso={setAviso} />}
    </div>
  );
}
