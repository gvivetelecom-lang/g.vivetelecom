// =====================================================================
// Tarifario de servicios técnicos y cobro por reclamo (v1.52)
//
// - Colección `tarifas`: código, descripción y precio (Gs., IVA incluido).
//   Solo el superadmin la ve y la edita. Las tarifas se desactivan, nunca
//   se borran, y cada cambio de precio queda en `historialPrecios`.
// - Cada reclamo guarda una COPIA del precio al momento de asignarlo
//   (`cargos`), de modo que cambiar el tarifario no altera lo ya cargado.
// - Informe de cobros con filtros, exportación a Excel y PDF para el cliente.
// =====================================================================

const TARIFAS_INICIALES = [
  ['VT-TI-001', 'Nivel 1 - Soporte técnico y atención primaria', 180000],
  ['VT-TI-002', 'Nivel 3 - Administración y configuración de servidores', 300000],
  ['VT-TI-003', 'Nivel 2 - Infraestructura y soporte de dispositivos', 250000],
  ['VT-TI-004', 'Nivel 3 - Infraestructura y soporte de facturación electrónica', 300000],
  ['VT-TI-005', 'Nivel 2 - Gestión de servidores de correo', 220000],
  ['VT-TI-006', 'Nivel 2 - Gestión de líneas y servicios de telefonía', 200000],
  ['VT-TI-007', 'Nivel 3 - Administración y estabilidad de red', 280000],
  ['VT-TI-008', 'Nivel 3 - Seguridad tecnológica y control de accesos', 350000],
  ['VT-TI-009', 'Nivel 2 - Monitoreo, continuidad y asistencia preventiva', 250000],
];

function fmtGsCobro(v) {
  return 'Gs. ' + Math.round(Number(v) || 0).toLocaleString('es-PY');
}

function puedeGestionarCobros(rol) {
  return rol === 'superadmin';
}

function totalCargosReclamo(r) {
  if (!r || r.sinCargo) return 0;
  return (r.cargos ?? []).reduce((s, c) => s + (Number(c.precio) || 0), 0);
}

// 'con_cargo' | 'sin_cargo' | 'pendiente'
function estadoCobroReclamo(r) {
  if (r.sinCargo) return 'sin_cargo';
  return (r.cargos ?? []).length > 0 ? 'con_cargo' : 'pendiente';
}

const ETIQUETA_COBRO = { con_cargo: 'Con cargo', sin_cargo: 'Sin cargo', pendiente: 'Sin definir' };

function useTarifas() {
  const [tarifas, setTarifas] = useState([]);
  useEffect(() => {
    const unsub = db.collection('tarifas').onSnapshot(
      (snap) => {
        const lista = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        lista.sort((a, b) => String(a.codigo ?? '').localeCompare(String(b.codigo ?? '')));
        setTarifas(lista);
      },
      (err) => console.error(err)
    );
    return unsub;
  }, []);
  return tarifas;
}

// ---------------------------------------------------------------------
// Tarifario (administración)
// ---------------------------------------------------------------------

function PanelTarifario({ onCerrar }) {
  const tarifas = useTarifas();
  const [editandoId, setEditandoId] = useState(null);
  const [codigo, setCodigo] = useState('');
  const [descripcion, setDescripcion] = useState('');
  const [precio, setPrecio] = useState('');
  const [error, setError] = useState(null);
  const [trabajando, setTrabajando] = useState(false);

  const limpiar = () => { setEditandoId(null); setCodigo(''); setDescripcion(''); setPrecio(''); setError(null); };

  const empezarEdicion = (t) => {
    setEditandoId(t.id); setCodigo(t.codigo ?? ''); setDescripcion(t.descripcion ?? '');
    setPrecio(String(t.precio ?? '')); setError(null);
  };

  const guardar = async (e) => {
    e.preventDefault();
    const cod = codigo.trim().toUpperCase();
    const desc = descripcion.trim();
    const monto = Math.round(Number(String(precio).replace(/\./g, '').replace(',', '.')));
    if (!cod || !desc) { setError('El código y la descripción son obligatorios.'); return; }
    if (!Number.isFinite(monto) || monto < 0) { setError('El precio no es válido.'); return; }
    if (tarifas.some((t) => t.codigo === cod && t.id !== editandoId)) { setError('Ya existe una tarifa con ese código.'); return; }
    setTrabajando(true); setError(null);
    try {
      const { uid, email } = usuarioActualReclamos();
      if (editandoId) {
        const actual = tarifas.find((t) => t.id === editandoId);
        const cambios = { codigo: cod, descripcion: desc, precio: monto };
        if (actual && actual.precio !== monto) {
          cambios.historialPrecios = firebase.firestore.FieldValue.arrayUnion({
            precioAnterior: actual.precio ?? null, precioNuevo: monto,
            fecha: firebase.firestore.Timestamp.now(), usuarioId: uid, usuarioEmail: email,
          });
        }
        await db.collection('tarifas').doc(editandoId).update(cambios);
      } else {
        await db.collection('tarifas').add({
          codigo: cod, descripcion: desc, precio: monto, activo: true,
          historialPrecios: [], fechaAlta: marcaTiempoServidor(),
        });
      }
      limpiar();
    } catch (err) {
      setError(err.code === 'permission-denied' ? 'Sin permiso: solo el superadmin administra el tarifario (¿se desplegaron las reglas v1.52?).' : 'No fue posible guardar la tarifa.');
      console.error(err);
    } finally { setTrabajando(false); }
  };

  const alternar = async (t) => {
    setError(null);
    try { await db.collection('tarifas').doc(t.id).update({ activo: !t.activo }); }
    catch (err) { setError('No fue posible actualizar la tarifa.'); console.error(err); }
  };

  const cargarIniciales = async () => {
    setTrabajando(true); setError(null);
    try {
      const batch = db.batch();
      TARIFAS_INICIALES.forEach(([cod, desc, monto]) => {
        batch.set(db.collection('tarifas').doc(), {
          codigo: cod, descripcion: desc, precio: monto, activo: true,
          historialPrecios: [], fechaAlta: marcaTiempoServidor(),
        });
      });
      await batch.commit();
    } catch (err) {
      setError(err.code === 'permission-denied' ? 'Sin permiso: ¿se desplegaron las reglas v1.52?' : 'No fue posible cargar las tarifas.');
      console.error(err);
    } finally { setTrabajando(false); }
  };

  return html`
    <div class="card" style=${{ marginBottom: '16px' }}>
      <div class="flex items-center justify-between" style=${{ marginBottom: '12px' }}>
        <div class="card-titulo" style=${{ margin: 0 }}>Tarifario de servicios técnicos (${tarifas.filter((t) => t.activo).length} activos)</div>
        <button class="btn btn-secundario" onClick=${onCerrar}>Cerrar</button>
      </div>
      <p class="texto-secundario" style=${{ marginTop: 0 }}>Precios en guaraníes, IVA incluido. Cambiar un precio no modifica los reclamos que ya lo tienen asignado.</p>
      ${error && html`<div class="login-error">${error}</div>`}

      <form onSubmit=${guardar} class="flex gap-16" style=${{ flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '12px' }}>
        <div class="campo" style=${{ flex: '0 1 140px', marginBottom: 0 }}>
          <label>Código</label>
          <input type="text" value=${codigo} onInput=${(e) => setCodigo(e.target.value)} placeholder="VT-TI-010" />
        </div>
        <div class="campo" style=${{ flex: '1 1 300px', marginBottom: 0 }}>
          <label>Descripción del servicio</label>
          <input type="text" value=${descripcion} onInput=${(e) => setDescripcion(e.target.value)} placeholder="Nivel 2 - ..." />
        </div>
        <div class="campo" style=${{ flex: '0 1 150px', marginBottom: 0 }}>
          <label>Precio (Gs.)</label>
          <input type="text" inputMode="numeric" value=${precio} onInput=${(e) => setPrecio(e.target.value)} placeholder="250000" />
        </div>
        <button type="submit" class="btn btn-principal" disabled=${trabajando}>${editandoId ? 'Guardar cambios' : 'Agregar'}</button>
        ${editandoId && html`<button type="button" class="btn btn-secundario" onClick=${limpiar}>Cancelar</button>`}
      </form>

      ${tarifas.length === 0
        ? html`
            <div style=${{ padding: '12px 0' }}>
              <p class="texto-secundario">Todavía no hay tarifas cargadas.</p>
              <button class="btn btn-secundario" onClick=${cargarIniciales} disabled=${trabajando}>Cargar las 9 tarifas de la planilla actual</button>
            </div>`
        : html`
            <table style=${{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style=${{ borderBottom: '1px solid var(--color-borde)', textAlign: 'left' }}>
                  <th style=${estiloTh}>Código</th>
                  <th style=${estiloTh}>Descripción del servicio</th>
                  <th style=${{ ...estiloTh, textAlign: 'right' }}>Precio por hora</th>
                  <th style=${estiloTh}></th>
                </tr>
              </thead>
              <tbody>
                ${tarifas.map((t) => html`
                  <tr key=${t.id} style=${{ borderBottom: '1px solid var(--color-borde)', opacity: t.activo ? 1 : 0.5 }}>
                    <td style=${estiloTd} class="mono">${t.codigo}</td>
                    <td style=${estiloTd}>
                      ${t.descripcion}
                      ${!t.activo && html`<span class="etiqueta-estado etiqueta-inactivo" style=${{ marginLeft: '6px' }}>Inactiva</span>`}
                      ${(t.historialPrecios ?? []).length > 0 && html`
                        <details style=${{ fontSize: 'var(--texto-etiqueta)' }}>
                          <summary class="texto-secundario" style=${{ cursor: 'pointer' }}>Historial de precios (${t.historialPrecios.length})</summary>
                          ${t.historialPrecios.slice().reverse().map((h, i) => html`
                            <div key=${i} class="texto-secundario">${fmtFechaHoraReclamo(h.fecha)}: ${fmtGsCobro(h.precioAnterior)} → ${fmtGsCobro(h.precioNuevo)} · ${h.usuarioEmail ?? ''}</div>`)}
                        </details>`}
                    </td>
                    <td style=${{ ...estiloTd, textAlign: 'right', fontWeight: 600 }}>${fmtGsCobro(t.precio)}</td>
                    <td style=${{ ...estiloTd, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button class="btn btn-secundario" style=${{ padding: '4px 10px', marginRight: '6px' }} onClick=${() => empezarEdicion(t)}>Editar</button>
                      <button class="btn btn-secundario" style=${{ padding: '4px 10px' }} onClick=${() => alternar(t)}>${t.activo ? 'Desactivar' : 'Activar'}</button>
                    </td>
                  </tr>`)}
              </tbody>
            </table>`}
    </div>
  `;
}

// ---------------------------------------------------------------------
// Cobro dentro del detalle de un reclamo (solo superadmin; también en
// reclamos resueltos o cerrados)
// ---------------------------------------------------------------------

function PanelCobroReclamo({ reclamo }) {
  const tarifas = useTarifas();
  const [lineas, setLineas] = useState(reclamo.cargos ?? []);
  const [sinCargo, setSinCargo] = useState(!!reclamo.sinCargo);
  const [motivo, setMotivo] = useState(reclamo.motivoSinCargo ?? '');
  const [elegida, setElegida] = useState('');
  const [trabajando, setTrabajando] = useState(false);
  const [error, setError] = useState(null);
  const [aviso, setAviso] = useState(null);

  const activas = tarifas.filter((t) => t.activo);
  const total = sinCargo ? 0 : lineas.reduce((s, c) => s + (Number(c.precio) || 0), 0);

  const claves = (arr) => (arr ?? []).map((c) => `${c.tarifaId}:${c.precio}`).join('|');
  const sucio = !!reclamo.sinCargo !== sinCargo
    || (sinCargo && (reclamo.motivoSinCargo ?? '') !== motivo.trim())
    || (!sinCargo && claves(lineas) !== claves(reclamo.cargos));

  const agregar = () => {
    const t = activas.find((x) => x.id === elegida);
    if (!t) return;
    setLineas([...lineas, { tarifaId: t.id, codigo: t.codigo, descripcion: t.descripcion, precio: t.precio }]);
    setElegida(''); setAviso(null);
  };

  const quitar = (i) => { setLineas(lineas.filter((_, idx) => idx !== i)); setAviso(null); };

  const guardar = async () => {
    if (sinCargo && !motivo.trim()) { setError('Indicá el motivo por el que el reclamo no se cobra.'); return; }
    setTrabajando(true); setError(null); setAviso(null);
    try {
      const cargos = sinCargo ? [] : lineas;
      const texto = sinCargo
        ? `Reclamo marcado sin cargo. Motivo: ${motivo.trim()}`
        : cargos.length > 0
        ? `Servicios de cobro actualizados: ${cargos.map((c) => c.codigo).join(', ')}`
        : 'Se quitaron los servicios de cobro del reclamo';
      await agregarSeguimientoReclamo(reclamo.id, { tipo: 'cobro', texto }, {
        cargos,
        totalCobro: sinCargo ? 0 : cargos.reduce((s, c) => s + (Number(c.precio) || 0), 0),
        sinCargo,
        motivoSinCargo: sinCargo ? motivo.trim() : null,
      });
      setAviso('Cobro guardado.');
    } catch (err) {
      setError(err.code === 'permission-denied' ? 'Sin permiso: ¿se desplegaron las reglas de la v1.52?' : 'No fue posible guardar el cobro.');
      console.error(err);
    } finally { setTrabajando(false); }
  };

  return html`
    <div class="card" style=${{ marginBottom: '16px' }}>
      <div class="card-titulo">Cobro del reclamo</div>
      ${error && html`<div class="login-error">${error}</div>`}

      <label style=${{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '12px' }}>
        <input type="checkbox" checked=${sinCargo} onChange=${(e) => { setSinCargo(e.target.checked); setAviso(null); }} /> Sin cargo (no se cobra este reclamo)
      </label>

      ${sinCargo
        ? html`
            <div class="campo">
              <label>Motivo (obligatorio)</label>
              <input type="text" value=${motivo} onInput=${(e) => setMotivo(e.target.value)} placeholder="ej: garantía, falla de nuestra red" />
            </div>`
        : html`<${React.Fragment}>
            <div class="flex gap-16" style=${{ flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '12px' }}>
              <div class="campo" style=${{ flex: '1 1 320px', marginBottom: 0 }}>
                <label>Servicio del tarifario</label>
                <select value=${elegida} onChange=${(e) => setElegida(e.target.value)}>
                  <option value="">${activas.length === 0 ? '— No hay tarifas cargadas —' : '— Elegir servicio —'}</option>
                  ${activas.map((t) => html`<option key=${t.id} value=${t.id}>${t.codigo} · ${t.descripcion} — ${fmtGsCobro(t.precio)}</option>`)}
                </select>
              </div>
              <button class="btn btn-secundario" onClick=${agregar} disabled=${!elegida}>Agregar servicio</button>
            </div>
            ${lineas.length === 0
              ? html`<p class="texto-secundario" style=${{ marginTop: 0 }}>Todavía no se definió el cobro de este reclamo.</p>`
              : lineas.map((c, i) => html`
                  <div key=${i} class="flex items-center justify-between" style=${{ padding: '8px 0', borderTop: '1px solid var(--color-borde)' }}>
                    <div><span class="mono texto-secundario">${c.codigo}</span> ${c.descripcion}</div>
                    <div style=${{ whiteSpace: 'nowrap' }}>
                      <strong>${fmtGsCobro(c.precio)}</strong>
                      <button class="btn btn-secundario" style=${{ padding: '2px 8px', marginLeft: '8px' }} onClick=${() => quitar(i)} title="Quitar">×</button>
                    </div>
                  </div>`)}
            <div class="flex items-center justify-between" style=${{ padding: '10px 0 0', borderTop: '2px solid var(--color-borde)', marginTop: '4px' }}>
              <span style=${{ fontWeight: 600 }}>Total a cobrar (IVA incluido)</span>
              <span style=${{ fontWeight: 700, fontSize: '18px' }}>${fmtGsCobro(total)}</span>
            </div>
          <//>`}

      <div style=${{ marginTop: '12px', display: 'flex', alignItems: 'center', gap: '12px' }}>
        <button class="btn btn-principal" onClick=${guardar} disabled=${trabajando || !sucio}>${trabajando ? 'Guardando…' : 'Guardar cobro'}</button>
        ${aviso && html`<span style=${{ color: 'var(--estado-activo)' }}>${aviso}</span>`}
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------
// Informe de cobros
// ---------------------------------------------------------------------

function aISOFecha(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function fmtFechaCorta(d) {
  return d ? d.toLocaleDateString('es-PY', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—';
}

function filasInformeCobros(reclamos, nombres, razones) {
  return reclamos.map((r) => {
    const cliente = nombres[r.clienteId] ?? '';
    const razon = razones[r.clienteId] ?? '';
    return {
      r,
      cliente,
      razon,
      destinatario: razon || cliente || r.clienteId,
      cobro: estadoCobroReclamo(r),
      total: totalCargosReclamo(r),
    };
  });
}

function exportarExcelCobros(filas, desde, hasta) {
  if (typeof XLSX === 'undefined') throw new Error('xlsx-no-cargado');
  const detalle = filas.map((f) => ({
    'Nº reclamo': f.r.numero,
    'Fecha': fmtFechaCorta(fechaDeReclamo(f.r.fechaCreacion)),
    'Cliente': f.cliente,
    'Razón social': f.razon,
    'Asunto': f.r.asunto,
    'Estado del reclamo': ESTADOS_RECLAMO[f.r.estado]?.etiqueta ?? f.r.estado,
    'Cobro': ETIQUETA_COBRO[f.cobro],
    'Servicios': (f.r.cargos ?? []).map((c) => `${c.codigo} ${c.descripcion}`).join(' + '),
    'Motivo sin cargo': f.r.sinCargo ? (f.r.motivoSinCargo ?? '') : '',
    'Importe (Gs., IVA incl.)': f.total,
  }));
  const hoja1 = XLSX.utils.json_to_sheet(detalle);
  hoja1['!cols'] = [{ wch: 14 }, { wch: 12 }, { wch: 28 }, { wch: 28 }, { wch: 40 }, { wch: 16 }, { wch: 12 }, { wch: 60 }, { wch: 28 }, { wch: 22 }];

  const grupos = {};
  filas.forEach((f) => {
    const g = grupos[f.destinatario] ?? (grupos[f.destinatario] = { 'Razón social / cliente': f.destinatario, 'Reclamos con cargo': 0, 'Reclamos sin cargo': 0, 'Pendientes de definir': 0, 'Total a cobrar (Gs.)': 0 });
    if (f.cobro === 'con_cargo') g['Reclamos con cargo'] += 1;
    else if (f.cobro === 'sin_cargo') g['Reclamos sin cargo'] += 1;
    else g['Pendientes de definir'] += 1;
    g['Total a cobrar (Gs.)'] += f.total;
  });
  const resumen = Object.values(grupos).sort((a, b) => b['Total a cobrar (Gs.)'] - a['Total a cobrar (Gs.)']);
  const hoja2 = XLSX.utils.json_to_sheet(resumen);
  hoja2['!cols'] = [{ wch: 36 }, { wch: 18 }, { wch: 18 }, { wch: 22 }, { wch: 22 }];

  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja1, 'Reclamos');
  XLSX.utils.book_append_sheet(libro, hoja2, 'Resumen por cliente');
  XLSX.writeFile(libro, `cobros-reclamos_${desde}_${hasta}.xlsx`);
}

async function descargarPdfCobros(filas, destinatario, desde, hasta) {
  if (!window.jspdf || !window.jspdf.jsPDF) throw new Error('jspdf-no-cargado');
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });
  const ANCHO = 297, MARGEN = 15, DER = ANCHO - MARGEN;
  const NARANJA = [242, 107, 29];
  const logo = await cargarLogoPres();
  const conCargo = filas.filter((f) => f.cobro === 'con_cargo' && f.total > 0)
    .sort((a, b) => (fechaDeReclamo(a.r.fechaCreacion) ?? 0) - (fechaDeReclamo(b.r.fechaCreacion) ?? 0));

  if (logo) doc.addImage(logo, 'PNG', MARGEN, 12, 38, 16.2);
  else { doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.text('VIVE TELECOM', MARGEN, 22); }
  doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(16);
  doc.text('DETALLE DE SERVICIOS TÉCNICOS', DER, 19, { align: 'right' });
  doc.setTextColor(60); doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text(`Período: ${fmtFechaCorta(new Date(desde + 'T00:00:00'))} al ${fmtFechaCorta(new Date(hasta + 'T00:00:00'))}`, DER, 26, { align: 'right' });
  doc.text(`Emitido: ${fmtFechaCorta(new Date())}`, DER, 31, { align: 'right' });
  doc.setDrawColor(...NARANJA); doc.setLineWidth(0.8); doc.line(MARGEN, 36, DER, 36);

  let y = 44;
  doc.setTextColor(120); doc.setFontSize(8); doc.setFont('helvetica', 'bold');
  doc.text('CLIENTE', MARGEN, y);
  y += 5;
  doc.setTextColor(20); doc.setFontSize(12);
  doc.text(String(destinatario), MARGEN, y);

  const varios = new Set(conCargo.map((f) => f.cliente)).size > 1;
  const cabecera = varios ? ['Fecha', 'Nº', 'Cliente', 'Asunto', 'Servicio', 'Importe (Gs.)'] : ['Fecha', 'Nº', 'Asunto', 'Servicio', 'Importe (Gs.)'];
  const cuerpo = [];
  conCargo.forEach((f) => {
    (f.r.cargos ?? []).forEach((c, i) => {
      const base = i === 0
        ? [fmtFechaCorta(fechaDeReclamo(f.r.fechaCreacion)), f.r.numero]
        : ['', ''];
      const fila = varios
        ? [...base, i === 0 ? f.cliente : '', i === 0 ? f.r.asunto : '', c.descripcion, Math.round(c.precio).toLocaleString('es-PY')]
        : [...base, i === 0 ? f.r.asunto : '', c.descripcion, Math.round(c.precio).toLocaleString('es-PY')];
      cuerpo.push(fila);
    });
  });
  const total = conCargo.reduce((s, f) => s + f.total, 0);
  const colImporte = cabecera.length - 1;

  doc.autoTable({
    startY: y + 8,
    margin: { left: MARGEN, right: MARGEN },
    head: [cabecera],
    body: cuerpo,
    theme: 'grid',
    styles: { font: 'helvetica', fontSize: 8.5, cellPadding: 2, lineColor: [210, 210, 210], textColor: [30, 30, 30], valign: 'top' },
    headStyles: { fillColor: NARANJA, textColor: 255, fontStyle: 'bold' },
    columnStyles: { 0: { cellWidth: 24 }, 1: { cellWidth: 28 }, [colImporte]: { cellWidth: 36, halign: 'right' } },
    didParseCell: (d) => { if (d.section === 'head' && d.column.index === colImporte) d.cell.styles.halign = 'right'; },
  });

  doc.autoTable({
    startY: doc.lastAutoTable.finalY + 4,
    margin: { left: DER - 100, right: MARGEN },
    body: [['TOTAL (IVA incluido)', fmtGsCobro(total)]],
    theme: 'plain',
    styles: { fontSize: 11, cellPadding: 2, fontStyle: 'bold', fillColor: [253, 236, 224] },
    columnStyles: { 0: { halign: 'left' }, 1: { halign: 'right' } },
  });

  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(110);
  doc.text('Importes expresados en guaraníes, IVA incluido.', MARGEN, doc.lastAutoTable.finalY + 10);

  const paginas = doc.getNumberOfPages();
  for (let i = 1; i <= paginas; i++) {
    doc.setPage(i);
    doc.setFontSize(8); doc.setTextColor(140);
    doc.text(`Vive Telecom S.A. · Página ${i} de ${paginas}`, ANCHO / 2, 202, { align: 'center' });
  }
  const limpio = String(destinatario).replace(/[^\w\-]+/g, '_').slice(0, 40);
  doc.save(`servicios-tecnicos_${limpio}_${desde}_${hasta}.pdf`);
}

function InformeCobros({ onAbrir }) {
  const hoy = new Date();
  const [desde, setDesde] = useState(aISOFecha(new Date(hoy.getFullYear(), hoy.getMonth(), 1)));
  const [hasta, setHasta] = useState(aISOFecha(hoy));
  const [reclamos, setReclamos] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);
  const [filtroRazon, setFiltroRazon] = useState('');
  const [filtroCobro, setFiltroCobro] = useState('todos');
  const [filtroEstado, setFiltroEstado] = useState('todos');
  const [busqueda, setBusqueda] = useState('');
  const [aviso, setAviso] = useState(null);
  const nombres = useNombresClientesGlobal();
  const razones = useRazonesSocialesGlobal();

  useEffect(() => {
    if (!desde || !hasta) return;
    let vivo = true;
    setCargando(true); setError(null);
    const ini = new Date(desde + 'T00:00:00');
    const fin = new Date(hasta + 'T23:59:59.999');
    db.collection('reclamos')
      .where('fechaCreacion', '>=', firebase.firestore.Timestamp.fromDate(ini))
      .where('fechaCreacion', '<=', firebase.firestore.Timestamp.fromDate(fin))
      .orderBy('fechaCreacion', 'desc').limit(2000).get()
      .then((snap) => { if (vivo) { setReclamos(snap.docs.map((d) => ({ id: d.id, ...d.data() }))); setCargando(false); } })
      .catch((err) => { if (vivo) { setError('No fue posible cargar los reclamos del período.'); setCargando(false); } console.error(err); });
    return () => { vivo = false; };
  }, [desde, hasta]);

  const opcionesRazon = useMemo(
    () => [...new Set(Object.values(razones).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [razones]
  );

  const filas = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return filasInformeCobros(reclamos, nombres, razones).filter((f) => {
      if (f.r.estado === 'cancelado') return false;
      if (filtroRazon && f.razon !== filtroRazon) return false;
      if (filtroCobro !== 'todos' && f.cobro !== filtroCobro) return false;
      if (filtroEstado === 'abiertos' && !ESTADOS_RECLAMO_ABIERTOS.includes(f.r.estado)) return false;
      if (filtroEstado !== 'todos' && filtroEstado !== 'abiertos' && f.r.estado !== filtroEstado) return false;
      if (q && ![f.r.numero, f.r.asunto, f.cliente, f.razon].some((v) => v && String(v).toLowerCase().includes(q))) return false;
      return true;
    });
  }, [reclamos, nombres, razones, filtroRazon, filtroCobro, filtroEstado, busqueda]);

  const resumen = useMemo(() => {
    const s = { total: 0, con: 0, sin: 0, pend: 0 };
    filas.forEach((f) => {
      if (f.cobro === 'con_cargo') { s.con += 1; s.total += f.total; }
      else if (f.cobro === 'sin_cargo') s.sin += 1;
      else s.pend += 1;
    });
    return s;
  }, [filas]);

  // El PDF para el cliente se arma para un único cliente / razón social
  const destinatarios = [...new Set(filas.filter((f) => f.cobro === 'con_cargo').map((f) => f.destinatario))];
  const puedePdf = destinatarios.length === 1;

  const exportarExcel = () => {
    setAviso(null);
    try { exportarExcelCobros(filas, desde, hasta); }
    catch (err) { setAviso('No fue posible generar el Excel.'); console.error(err); }
  };
  const generarPdf = async () => {
    setAviso(null);
    try { await descargarPdfCobros(filas, destinatarios[0], desde, hasta); }
    catch (err) { setAviso('No fue posible generar el PDF.'); console.error(err); }
  };

  return html`
    <div>
      <div class="card" style=${{ marginBottom: '16px' }}>
        <div class="flex gap-16" style=${{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div class="campo" style=${{ flex: '0 1 160px', marginBottom: 0 }}>
            <label>Reclamos creados desde</label>
            <input type="date" value=${desde} onInput=${(e) => setDesde(e.target.value)} />
          </div>
          <div class="campo" style=${{ flex: '0 1 160px', marginBottom: 0 }}>
            <label>Hasta</label>
            <input type="date" value=${hasta} onInput=${(e) => setHasta(e.target.value)} />
          </div>
          <div class="campo" style=${{ flex: '1 1 220px', marginBottom: 0 }}>
            <label>Razón social</label>
            <select value=${filtroRazon} onChange=${(e) => setFiltroRazon(e.target.value)}>
              <option value="">Todas</option>
              ${opcionesRazon.map((r) => html`<option key=${r} value=${r}>${r}</option>`)}
            </select>
          </div>
          <div class="campo" style=${{ flex: '0 1 160px', marginBottom: 0 }}>
            <label>Cobro</label>
            <select value=${filtroCobro} onChange=${(e) => setFiltroCobro(e.target.value)}>
              <option value="todos">Todos</option>
              <option value="con_cargo">Con cargo</option>
              <option value="sin_cargo">Sin cargo</option>
              <option value="pendiente">Sin definir</option>
            </select>
          </div>
          <div class="campo" style=${{ flex: '0 1 170px', marginBottom: 0 }}>
            <label>Estado del reclamo</label>
            <select value=${filtroEstado} onChange=${(e) => setFiltroEstado(e.target.value)}>
              <option value="todos">Todos</option>
              <option value="abiertos">Abiertos (sin finalizar)</option>
              ${Object.entries(ESTADOS_RECLAMO).filter(([v]) => v !== 'cancelado').map(([v, info]) => html`<option key=${v} value=${v}>${info.etiqueta}</option>`)}
            </select>
          </div>
          <div class="campo" style=${{ flex: '1 1 200px', marginBottom: 0 }}>
            <label>Buscar</label>
            <input type="text" placeholder="Número, asunto, cliente…" value=${busqueda} onInput=${(e) => setBusqueda(e.target.value)} />
          </div>
        </div>
      </div>

      <div class="flex gap-16" style=${{ flexWrap: 'wrap', marginBottom: '16px' }}>
        <${TarjetaResumenReclamo} titulo="Total a cobrar" valor=${fmtGsCobro(resumen.total)} color="var(--estado-activo)" />
        <${TarjetaResumenReclamo} titulo="Reclamos con cargo" valor=${resumen.con} />
        <${TarjetaResumenReclamo} titulo="Sin cargo" valor=${resumen.sin} />
        <${TarjetaResumenReclamo} titulo="Sin definir" valor=${resumen.pend} color=${resumen.pend > 0 ? 'var(--estado-pendiente)' : undefined} />
      </div>

      <div class="flex items-center gap-8" style=${{ marginBottom: '12px', flexWrap: 'wrap' }}>
        <button class="btn btn-secundario" onClick=${exportarExcel} disabled=${filas.length === 0}><i class="fa-solid fa-file-excel"></i> Exportar a Excel</button>
        <button class="btn btn-secundario" onClick=${generarPdf} disabled=${!puedePdf}><i class="fa-solid fa-file-pdf"></i> PDF para el cliente</button>
        ${!puedePdf && html`<span class="texto-secundario">${destinatarios.length === 0 ? 'No hay reclamos con cargo en este filtro.' : 'Para el PDF filtrá por una sola razón social o cliente.'}</span>`}
        ${aviso && html`<span style=${{ color: 'var(--estado-suspendido)' }}>${aviso}</span>`}
      </div>

      <div class="card" style=${{ padding: 0 }}>
        ${error && html`<div class="login-error" style=${{ margin: '16px' }}>${error}</div>`}
        ${cargando
          ? html`<div style=${{ padding: '32px', textAlign: 'center' }} class="texto-secundario">Cargando…</div>`
          : filas.length === 0
          ? html`<div style=${{ padding: '32px', textAlign: 'center' }} class="texto-secundario">No hay reclamos con estos filtros.</div>`
          : html`
              <table style=${{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style=${{ borderBottom: '1px solid var(--color-borde)', textAlign: 'left' }}>
                    <th style=${estiloTh}>Nº</th>
                    <th style=${estiloTh}>Fecha</th>
                    <th style=${estiloTh}>Cliente</th>
                    <th style=${estiloTh}>Razón social</th>
                    <th style=${estiloTh}>Asunto</th>
                    <th style=${estiloTh}>Estado</th>
                    <th style=${estiloTh}>Servicios</th>
                    <th style=${{ ...estiloTh, textAlign: 'right' }}>Importe</th>
                  </tr>
                </thead>
                <tbody>
                  ${filas.map((f) => html`
                    <tr key=${f.r.id} onClick=${() => onAbrir(f.r.id)} style=${{ borderBottom: '1px solid var(--color-borde)', cursor: 'pointer' }}>
                      <td style=${estiloTd} class="mono">${f.r.numero}</td>
                      <td style=${estiloTd}>${fmtFechaCorta(fechaDeReclamo(f.r.fechaCreacion))}</td>
                      <td style=${estiloTd}>${f.cliente || '—'}</td>
                      <td style=${estiloTd}>${f.razon || '—'}</td>
                      <td style=${estiloTd}>${f.r.asunto}</td>
                      <td style=${estiloTd}><${EtiquetaEstadoReclamo} estado=${f.r.estado} /></td>
                      <td style=${estiloTd}>${(f.r.cargos ?? []).map((c) => c.codigo).join(', ') || '—'}</td>
                      <td style=${{ ...estiloTd, textAlign: 'right', whiteSpace: 'nowrap' }}>
                        ${f.cobro === 'con_cargo' ? html`<strong>${fmtGsCobro(f.total)}</strong>` : html`<span class="texto-secundario">${ETIQUETA_COBRO[f.cobro]}</span>`}
                      </td>
                    </tr>`)}
                </tbody>
              </table>`}
      </div>
    </div>
  `;
}
