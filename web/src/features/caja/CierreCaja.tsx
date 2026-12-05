import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, type SesionCaja } from '../../lib/api';
import { soles } from '../hospedaje/formato';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Aviso, Entrada } from '../../components/ui/form';
import { conteoParaEnviar, DENOMINACIONES, hayCantidadInvalida, totalContado } from './conteo';

/**
 * Cierre de caja formal (observaciones de gerencia D8–D10): se cuentan billetes y monedas, se declara cada otro medio
 * de pago y, si algo no cuadra, se justifica. Es a ciegas: lo esperado y la diferencia se ven recién al cerrar.
 */
export function CierreCaja({ s, onCerrada }: { s: SesionCaja; onCerrada: (r: SesionCaja) => void }) {
  const [cantidades, setCantidades] = useState<Record<string, string>>({});
  const [declarados, setDeclarados] = useState<Record<number, string>>({});
  const [justificacion, setJustificacion] = useState('');
  const otros = s.porMetodo.filter((m) => !m.efectivo);
  const total = totalContado(cantidades);
  const invalida = hayCantidadInvalida(cantidades);
  const faltaDeclarar = otros.some((m) => (declarados[m.metodoPagoId] ?? '') === '');

  const cerrar = useMutation({
    mutationFn: () =>
      api<SesionCaja>('/caja/cerrar', {
        method: 'POST',
        body: JSON.stringify({
          conteo: conteoParaEnviar(cantidades),
          declarados: otros.map((m) => ({ metodoPagoId: m.metodoPagoId, monto: Number(declarados[m.metodoPagoId] || 0) })),
          justificacion: justificacion.trim() || null,
        }),
      }),
    onSuccess: (r) => { setCantidades({}); setDeclarados({}); setJustificacion(''); onCerrada(r); },
  });
  const pideJustificar = cerrar.error?.message.includes('no cuadra');

  return (
    <Card className="flex flex-col gap-4 p-4">
      <div>
        <h3 className="font-semibold">Cerrar caja (arqueo)</h3>
        <p className="text-sm text-tinta-suave">Cuenta el cajón por billetes y monedas. El cierre es a ciegas: lo que el sistema esperaba se ve después de cerrar.</p>
      </div>

      <table className="w-full text-sm">
        <thead className="text-left text-xs tracking-wide text-tinta-suave uppercase">
          <tr><th className="pb-1">Denominación</th><th className="pb-1 text-center">Cantidad</th><th className="pb-1 text-right">Subtotal</th></tr>
        </thead>
        <tbody>
          {DENOMINACIONES.map((d) => {
            const clave = String(d.valor);
            const n = Number(cantidades[clave]);
            return (
              <tr key={clave} className="border-t border-borde">
                <td className="py-1"><span className="tabular-nums">{soles(d.valor)}</span> <span className="text-xs text-tinta-suave">{d.tipo.toLowerCase()}</span></td>
                <td className="py-1">
                  <Entrada aria-label={`Cantidad de ${d.tipo.toLowerCase()}s de ${soles(d.valor)}`} type="number" inputMode="numeric" min={0} step={1} value={cantidades[clave] ?? ''} onChange={(e) => setCantidades({ ...cantidades, [clave]: e.target.value })} className="h-8 w-20 text-center tabular-nums" placeholder="0" />
                </td>
                <td className="py-1 text-right tabular-nums text-tinta-suave">{Number.isInteger(n) && n > 0 ? soles((Math.round(d.valor * 100) * n) / 100) : '—'}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot><tr className="border-t-2 border-tinta/20 font-semibold"><td className="pt-2" colSpan={2}>Efectivo contado</td><td className="pt-2 text-right text-base tabular-nums">{soles(total)}</td></tr></tfoot>
      </table>
      {invalida && <Aviso>Las cantidades son unidades enteras (sin decimales).</Aviso>}

      {otros.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-borde pt-3">
          <p className="text-sm text-tinta-suave">Otros medios del turno: suma los vouchers del POS y lo que muestra cada aplicación.</p>
          {otros.map((m) => (
            <div key={m.codigo} className="grid grid-cols-[1fr_110px] items-center gap-3">
              <label htmlFor={`decl-${m.codigo}`} className="text-sm">{m.metodo}</label>
              <Entrada id={`decl-${m.codigo}`} type="number" min={0} step="0.10" placeholder="S/" value={declarados[m.metodoPagoId] ?? ''} onChange={(e) => setDeclarados({ ...declarados, [m.metodoPagoId]: e.target.value })} className="text-right tabular-nums" />
            </div>
          ))}
        </div>
      )}

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Observaciones del cierre</span>
        <textarea
          className={`min-h-16 w-full rounded-lg border bg-white px-3 py-2 text-sm ${pideJustificar ? 'border-ocupada' : 'border-borde'}`}
          maxLength={500}
          value={justificacion}
          onChange={(e) => setJustificacion(e.target.value)}
          placeholder="Obligatorio si la caja no cuadra: explica la diferencia"
        />
      </label>
      {cerrar.error && <Aviso>{cerrar.error.message}</Aviso>}
      <Button variante="primario" className="h-10" disabled={invalida || faltaDeclarar || cerrar.isPending} onClick={() => cerrar.mutate()}>
        Cerrar caja con {soles(total)} en efectivo
      </Button>
      {faltaDeclarar && <span className="text-xs text-tinta-suave">Declara cada medio de pago (0 si no tienes nada).</span>}
    </Card>
  );
}
