import { Workbook, Worksheet } from 'exceljs';
import { Columna, Reporte, Valor } from '../domain/reporte';

/**
 * Convierte un reporte en una hoja de cálculo real (spec S-13 D2): números como números, con formato de moneda,
 * porcentaje y fecha, para que se puedan sumar y filtrar en Excel. Las fechas y horas se muestran en hora de Lima.
 */
const FORMATO: Record<Columna['tipo'], string | undefined> = {
  texto: undefined,
  numero: '#,##0.##',
  moneda: '"S/" #,##0.00',
  porcentaje: '0.0"%"',
  fecha: 'dd/mm/yyyy',
  fechahora: 'dd/mm/yyyy hh:mm',
};

function celda(v: Valor, tipo: Columna['tipo']): string | number | Date | null {
  if (v === null || v === undefined || v === '') return null;
  if (tipo === 'fecha' && typeof v === 'string') return new Date(`${v.slice(0, 10)}T00:00:00Z`);
  // Excel no tiene zona horaria: se escribe la hora de Lima como si fuera UTC para que se vea igual que en pantalla
  if (tipo === 'fechahora' && typeof v === 'string') return new Date(Date.parse(v) - 5 * 3_600_000);
  return v;
}

function tabla(ws: Worksheet, filaInicial: number, columnas: Columna[], filas: Array<Record<string, Valor>>, totales?: Record<string, Valor>): number {
  let r = filaInicial;
  const encabezado = ws.getRow(r);
  columnas.forEach((col, i) => {
    const cel = encabezado.getCell(i + 1);
    cel.value = col.titulo;
    cel.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F2937' } };
  });
  r++;
  for (const f of filas) {
    const fila = ws.getRow(r++);
    columnas.forEach((col, i) => {
      const cel = fila.getCell(i + 1);
      cel.value = celda(f[col.clave], col.tipo);
      if (FORMATO[col.tipo]) cel.numFmt = FORMATO[col.tipo]!;
    });
  }
  if (totales) {
    const fila = ws.getRow(r++);
    columnas.forEach((col, i) => {
      const cel = fila.getCell(i + 1);
      cel.value = celda(totales[col.clave] ?? null, typeof totales[col.clave] === 'string' ? 'texto' : col.tipo);
      cel.font = { bold: true };
      if (FORMATO[col.tipo] && typeof totales[col.clave] === 'number') cel.numFmt = FORMATO[col.tipo]!;
    });
  }
  return r;
}

export async function reporteAXlsx(rep: Reporte): Promise<Buffer> {
  const wb = new Workbook();
  wb.creator = 'Sistema hotelero';
  wb.created = new Date();
  const ws = wb.addWorksheet(rep.titulo.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '));
  ws.getCell('A1').value = rep.titulo;
  ws.getCell('A1').font = { bold: true, size: 14 };
  ws.getCell('A2').value = `Sucursal: ${rep.sucursal}`;
  ws.getCell('A3').value = rep.filtros.map((f) => `${f.etiqueta}: ${f.valor}`).join(' · ') || 'Sin filtros';
  ws.getCell('A4').value = `Generado: ${new Date(rep.generado).toLocaleString('es-PE', { timeZone: 'America/Lima' })}`;
  let r = 6;
  if (rep.tarjetas?.length) {
    for (const t of rep.tarjetas) {
      ws.getCell(r, 1).value = t.etiqueta;
      const v = ws.getCell(r, 2);
      v.value = t.valor;
      if (FORMATO[t.tipo]) v.numFmt = FORMATO[t.tipo]!;
      if (t.variacion !== undefined && t.variacion !== null) ws.getCell(r, 3).value = `${t.variacion > 0 ? '+' : ''}${t.variacion} % vs. periodo anterior`;
      r++;
    }
    r++;
  }
  r = tabla(ws, r, rep.columnas, rep.filas, rep.totales);
  for (const s of rep.secciones ?? []) {
    r++;
    ws.getCell(r++, 1).value = s.titulo;
    ws.getCell(r - 1, 1).font = { bold: true, size: 12 };
    r = tabla(ws, r, s.columnas, s.filas, s.totales);
  }
  const anchos = Math.max(rep.columnas.length, ...(rep.secciones ?? []).map((s) => s.columnas.length));
  for (let i = 1; i <= anchos; i++) ws.getColumn(i).width = i === 1 ? 24 : 18;
  return Buffer.from(await wb.xlsx.writeBuffer());
}
