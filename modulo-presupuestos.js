// modulo-presupuestos.js — Presupuestos para clientes y prospectos.
//
// Flujo: el operador carga el costo que le pasó el proveedor, define el
// margen de cada línea (el precio de venta se calcula solo), elige a quién
// va dirigido y genera el PDF. Cada presupuesto tiene un número correlativo
// anual (PRE-2026-0001) y un estado con historial inmutable:
//   Borrador → Enviado → Aprobado → Cobrado   (o Rechazado / Anulado)
// Los costos y márgenes son internos: el PDF nunca los muestra.
// Solo lo usan los roles superadmin y comercial (ver firestore.rules).
//
// Se carga después de modulo-reclamos.js (reutiliza sus utilidades de
// fecha, usuario actual y buscador de clientes) y antes de modulo-clientes.js.

const ESTADOS_PRESUPUESTO = {
  borrador:  { etiqueta: 'Borrador',  clase: 'etiqueta-inactivo' },
  enviado:   { etiqueta: 'Enviado',   clase: 'etiqueta-info' },
  aprobado:  { etiqueta: 'Aprobado',  clase: 'etiqueta-pendiente' },
  cobrado:   { etiqueta: 'Cobrado',   clase: 'etiqueta-activo' },
  rechazado: { etiqueta: 'Rechazado', clase: 'etiqueta-suspendido' },
  anulado:   { etiqueta: 'Anulado',   clase: 'etiqueta-inactivo' },
};

const TRANSICIONES_PRESUPUESTO = {
  borrador:  ['enviado', 'anulado'],
  enviado:   ['aprobado', 'rechazado', 'anulado'],
  aprobado:  ['cobrado', 'anulado'],
  cobrado:   [],
  rechazado: [],
  anulado:   [],
};

// Al guardar una revisión, la versión anterior en estos estados pasa a Anulado
const ESTADOS_REEMPLAZABLES_PRESUPUESTO = ['enviado', 'aprobado'];

// Estados en los que escribir el motivo es obligatorio
const MOTIVO_OBLIGATORIO_PRESUPUESTO = ['rechazado', 'anulado'];

const MONEDAS_PRESUPUESTO = { USD: 'Dólares (US$)', PYG: 'Guaraníes (Gs.)' };
const TASAS_IVA_PRESUPUESTO = [
  { valor: 10, etiqueta: '10 %' },
  { valor: 5, etiqueta: '5 %' },
  { valor: 0, etiqueta: 'Exenta' },
];

function puedeGestionarPresupuestos(rol) {
  return rol === 'superadmin' || rol === 'comercial';
}

// ---------------------------------------------------------------------
// Números y montos
// ---------------------------------------------------------------------

function redondearMontoPres(v, moneda) {
  const n = Number(v) || 0;
  return moneda === 'USD' ? Math.round((n + Number.EPSILON) * 100) / 100 : Math.round(n);
}

function fmtMontoPres(v, moneda) {
  const n = Number(v) || 0;
  if (moneda === 'USD') {
    return 'US$ ' + n.toLocaleString('es-PY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return 'Gs. ' + Math.round(n).toLocaleString('es-PY');
}

function fmtNumeroPres(v, moneda) {
  const n = Number(v) || 0;
  return moneda === 'USD'
    ? n.toLocaleString('es-PY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : Math.round(n).toLocaleString('es-PY');
}

// Interpreta lo que escribe el operador: "1500000", "1.500.000", "1.500",
// "1500,50", "1.500,50", "12.5". Un punto seguido de exactamente 3 dígitos
// se toma como separador de miles (nunca se cotiza con 3 decimales).
function leerNumeroPres(texto) {
  let s = String(texto ?? '').trim().replace(/\s/g, '');
  if (!s) return NaN;
  if (s.includes(',')) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else {
    const puntos = (s.match(/\./g) || []).length;
    if (puntos > 1) s = s.replace(/\./g, '');
    else if (puntos === 1 && /^\d{1,3}\.\d{3}$/.test(s)) s = s.replace('.', '');
  }
  return /^-?\d*\.?\d+$/.test(s) ? parseFloat(s) : NaN;
}

function textoPrecioPres(v, moneda) {
  if (!isFinite(v)) return '';
  return moneda === 'USD' ? v.toFixed(2) : String(Math.round(v));
}

function textoMargenPres(m) {
  return isFinite(m) ? String(Math.round(m * 100) / 100) : '';
}

// ---------------------------------------------------------------------
// Cálculo de líneas y totales
// ---------------------------------------------------------------------

// La línea del editor guarda todo como texto; esto la pasa a números
function lineaANumerica(l) {
  return {
    descripcion: (l.descripcion ?? '').trim(),
    cantidad: leerNumeroPres(l.cantidad),
    unidad: (l.unidad ?? '').trim(),
    proveedor: (l.proveedor ?? '').trim(),
    costoUnitario: leerNumeroPres(l.costo),
    margenPct: leerNumeroPres(l.margen),
    precioUnitario: leerNumeroPres(l.precio),
    iva: Number(l.iva) || 0,
  };
}

// Cambia un campo de una línea y recalcula lo que depende de él:
// costo o margen → precio; precio → margen.
function actualizarLineaPres(l, campo, valor, moneda) {
  const nueva = { ...l, [campo]: valor };
  if (campo === 'costo' || campo === 'margen') {
    const costo = leerNumeroPres(nueva.costo);
    const margen = leerNumeroPres(nueva.margen);
    if (isFinite(costo) && isFinite(margen)) {
      nueva.precio = textoPrecioPres(redondearMontoPres(costo * (1 + margen / 100), moneda), moneda);
    }
  } else if (campo === 'precio') {
    const costo = leerNumeroPres(nueva.costo);
    const precio = leerNumeroPres(nueva.precio);
    if (isFinite(costo) && costo > 0 && isFinite(precio)) {
      nueva.margen = textoMargenPres((precio / costo - 1) * 100);
    }
  }
  return nueva;
}

function calcularTotalesPres(items, moneda) {
  let subtotal = 0, iva5 = 0, iva10 = 0, costoTotal = 0;
  items.forEach((it) => {
    const cant = isFinite(it.cantidad) ? it.cantidad : 0;
    const precio = isFinite(it.precioUnitario) ? it.precioUnitario : 0;
    const costo = isFinite(it.costoUnitario) ? it.costoUnitario : 0;
    const sub = redondearMontoPres(cant * precio, moneda);
    subtotal += sub;
    costoTotal += cant * costo;
    if (it.iva === 5) iva5 += redondearMontoPres(sub * 0.05, moneda);
    if (it.iva === 10) iva10 += redondearMontoPres(sub * 0.10, moneda);
  });
  costoTotal = redondearMontoPres(costoTotal, moneda);
  const total = redondearMontoPres(subtotal + iva5 + iva10, moneda);
  const ganancia = redondearMontoPres(subtotal - costoTotal, moneda);
  return {
    subtotal: redondearMontoPres(subtotal, moneda),
    iva5: redondearMontoPres(iva5, moneda),
    iva10: redondearMontoPres(iva10, moneda),
    total, costoTotal, ganancia,
    margenVentaPct: subtotal > 0 ? (ganancia / subtotal) * 100 : 0,
  };
}

function subtotalLineaPres(it, moneda) {
  const cant = isFinite(it.cantidad) ? it.cantidad : 0;
  const precio = isFinite(it.precioUnitario) ? it.precioUnitario : 0;
  return redondearMontoPres(cant * precio, moneda);
}

// ---------------------------------------------------------------------
// Fechas
// ---------------------------------------------------------------------

function fechaCortaPres(ts) {
  const d = fechaDeReclamo(ts);
  return d ? d.toLocaleDateString('es-PY', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—';
}

function inputFechaPres(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// "2026-12-20" → mediodía local (evita corrimientos por zona horaria)
function fechaDesdeInputPres(texto) {
  const [a, m, d] = String(texto).split('-').map(Number);
  return new Date(a, (m || 1) - 1, d || 1, 12, 0, 0);
}

function presupuestoVencido(p) {
  if (p.estado !== 'enviado') return false;
  const v = fechaDeReclamo(p.fechaVencimiento);
  if (!v) return false;
  // vence al terminar el día de vencimiento
  return v.getTime() + 12 * 3600 * 1000 < Date.now();
}

function EtiquetaEstadoPresupuesto({ estado }) {
  const info = ESTADOS_PRESUPUESTO[estado] ?? { etiqueta: estado, clase: 'etiqueta-info' };
  return html`<span class="etiqueta-estado ${info.clase}">${info.etiqueta}</span>`;
}

// ---------------------------------------------------------------------
// Datos
// ---------------------------------------------------------------------

function useNombreUsuarioActual() {
  const [nombre, setNombre] = useState(null);
  useEffect(() => {
    const u = auth.currentUser;
    if (!u) return;
    db.collection('usuarios').doc(u.uid).get()
      .then((d) => setNombre(d.exists ? (d.data().nombre ?? null) : null))
      .catch(() => {});
  }, []);
  return nombre ?? auth.currentUser?.displayName ?? auth.currentUser?.email ?? '';
}

function usePresupuestosGlobal(limite) {
  const [presupuestos, setPresupuestos] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);
  useEffect(() => {
    setError(null);
    const unsub = db.collection('presupuestos').orderBy('fechaCreacion', 'desc').limit(limite).onSnapshot(
      (snap) => {
        setPresupuestos(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        setCargando(false);
      },
      (err) => {
        setError(err.code === 'permission-denied'
          ? 'Sin permiso para ver presupuestos. ¿Se desplegaron las reglas de Firestore de la v1.49 y tu rol es superadmin o comercial?'
          : 'No fue posible cargar los presupuestos.');
        setCargando(false);
        console.error(err);
      }
    );
    return unsub;
  }, [limite]);
  return { presupuestos, cargando, error };
}

function usePresupuestosCliente(clienteId) {
  const [filas, setFilas] = useState([]);
  useEffect(() => {
    const unsub = db.collection('presupuestos').where('clienteId', '==', clienteId).onSnapshot(
      (snap) => {
        const f = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        f.sort((a, b) => (fechaDeReclamo(b.fechaCreacion)?.getTime() ?? 0) - (fechaDeReclamo(a.fechaCreacion)?.getTime() ?? 0));
        setFilas(f);
      },
      (err) => console.error(err)
    );
    return unsub;
  }, [clienteId]);
  return filas;
}

// ---------------------------------------------------------------------
// Operaciones (el presupuesto y su historial se escriben juntos)
// ---------------------------------------------------------------------

function armarDocumentoPresupuesto(f) {
  // f: datos del editor ya validados
  const items = f.items.map(lineaANumerica).map((it) => ({
    descripcion: it.descripcion,
    cantidad: it.cantidad,
    unidad: it.unidad || null,
    proveedor: it.proveedor || null,
    costoUnitario: isFinite(it.costoUnitario) ? it.costoUnitario : null,
    margenPct: isFinite(it.margenPct) ? it.margenPct : null,
    precioUnitario: it.precioUnitario,
    iva: it.iva,
  }));
  const t = calcularTotalesPres(
    items.map((i) => ({ ...i, costoUnitario: i.costoUnitario ?? 0 })),
    f.moneda
  );
  const emision = fechaDesdeInputPres(f.fechaEmision);
  const vence = new Date(emision.getTime() + f.validezDias * 86400000);
  return {
    solicitanteTipo: f.solicitanteTipo,
    clienteId: f.clienteId || null,
    solicitanteNombre: f.solicitanteNombre,
    solicitanteDocumento: f.solicitanteDocumento || null,
    solicitanteTelefono: f.solicitanteTelefono || null,
    solicitanteEmail: f.solicitanteEmail || null,
    solicitanteDireccion: f.solicitanteDireccion || null,
    personaSolicita: f.personaSolicita || null,
    contactoPersona: f.contactoPersona || null,
    moneda: f.moneda,
    fechaEmision: firebase.firestore.Timestamp.fromDate(emision),
    validezDias: f.validezDias,
    fechaVencimiento: firebase.firestore.Timestamp.fromDate(vence),
    formaPago: f.formaPago || null,
    plazoEntrega: f.plazoEntrega || null,
    observaciones: f.observaciones || null,
    items,
    subtotal: t.subtotal, iva5: t.iva5, iva10: t.iva10, total: t.total,
    costoTotal: t.costoTotal, ganancia: t.ganancia,
    firmanteNombre: f.firmanteNombre,
    firmanteEmail: usuarioActualReclamos().email,
  };
}

async function crearPresupuesto(datos, { origen = null } = {}) {
  const { uid, email } = usuarioActualReclamos();
  const presRef = db.collection('presupuestos').doc();
  const histRef = presRef.collection('historial').doc();

  const base = {
    ...datos,
    estado: 'borrador',
    cobro: null,
    fechaCobro: null,
    fechaCreacion: marcaTiempoServidor(),
    creadoPor: uid,
    creadoPorEmail: email,
    ultimaModificacion: { usuarioId: uid, fecha: marcaTiempoServidor() },
  };
  const entradaInicial = {
    tipo: 'creacion',
    texto: origen ? `Revisión creada a partir de ${origen.numero}.` : 'Presupuesto creado como borrador.',
    estadoAnterior: null, estadoNuevo: 'borrador', motivo: null,
    usuarioId: uid, usuarioEmail: email, fecha: marcaTiempoServidor(),
  };

  if (origen) {
    // Revisión: mismo número base + sufijo -R2, -R3…
    const numeroBase = origen.numeroBase ?? origen.numero;
    const origenRef = db.collection('presupuestos').doc(origen.id);
    // Se relee el original: pudo cambiar de estado mientras se armaba la revisión
    const origenActual = (await origenRef.get()).data();
    if (!origenActual) throw Object.assign(new Error('origen-inexistente'), { codigoPres: 'origen-inexistente' });
    if (origenActual.estado === 'cobrado') throw Object.assign(new Error('revision-cobrado'), { codigoPres: 'revision-cobrado' });
    const previas = await db.collection('presupuestos').where('numeroBase', '==', numeroBase).get();
    const revMax = Math.max(1, ...previas.docs.map((d) => d.data().revision ?? 1));
    if ((origenActual.revision ?? 1) < revMax) throw Object.assign(new Error('revision-no-ultima'), { codigoPres: 'revision-no-ultima', revMax });
    const rev = revMax + 1;
    const numero = `${numeroBase}-R${rev}`;
    const batch = db.batch();
    batch.set(presRef, { ...base, numero, numeroBase, revision: rev, origenId: origen.id });
    batch.set(histRef, entradaInicial);
    // La versión anterior vigente (enviada o aprobada) pasa a Anulado
    if (ESTADOS_REEMPLAZABLES_PRESUPUESTO.includes(origenActual.estado)) {
      batch.update(origenRef, {
        estado: 'anulado',
        reemplazadoPor: numero,
        ultimaModificacion: { usuarioId: uid, fecha: marcaTiempoServidor() },
      });
      batch.set(origenRef.collection('historial').doc(), {
        tipo: 'estado',
        texto: `Estado cambiado a Anulado. Reemplazado por la revisión ${numero}.`,
        estadoAnterior: origenActual.estado, estadoNuevo: 'anulado',
        motivo: `Reemplazado por la revisión ${numero}`,
        usuarioId: uid, usuarioEmail: email, fecha: marcaTiempoServidor(),
      });
    }
    await batch.commit();
    return numero;
  }

  const anio = new Date().getFullYear();
  const contadorRef = db.collection('contadores').doc(`presupuestos_${anio}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(contadorRef);
    const nuevo = (snap.exists ? (snap.data().ultimo ?? 0) : 0) + 1;
    tx.set(contadorRef, { ultimo: nuevo });
    const numero = `PRE-${anio}-${String(nuevo).padStart(4, '0')}`;
    tx.set(presRef, { ...base, numero, numeroBase: numero, revision: 1, origenId: null });
    tx.set(histRef, entradaInicial);
    return numero;
  });
}

async function guardarEdicionPresupuesto(id, datos) {
  const { uid } = usuarioActualReclamos();
  await db.collection('presupuestos').doc(id).update({
    ...datos,
    ultimaModificacion: { usuarioId: uid, fecha: marcaTiempoServidor() },
  });
}

async function cambiarEstadoPresupuesto(p, nuevoEstado, motivo, cobro) {
  const { uid, email } = usuarioActualReclamos();
  const ref = db.collection('presupuestos').doc(p.id);
  const cambios = { estado: nuevoEstado, ultimaModificacion: { usuarioId: uid, fecha: marcaTiempoServidor() } };
  let detalle = '';
  if (nuevoEstado === 'enviado') cambios.fechaEnvio = marcaTiempoServidor();
  if (nuevoEstado === 'cobrado' && cobro) {
    cambios.cobro = cobro;
    cambios.fechaCobro = cobro.fecha;
    detalle = cobro.forma === 'transferencia'
      ? ` Cobro por transferencia Nº ${cobro.numeroTransferencia} por ${fmtMontoPres(cobro.monto, p.moneda)}.`
      : ` Cobro en efectivo por ${fmtMontoPres(cobro.monto, p.moneda)}.`;
  }
  const batch = db.batch();
  batch.update(ref, cambios);
  batch.set(ref.collection('historial').doc(), {
    tipo: 'estado',
    texto: `Estado cambiado a ${ESTADOS_PRESUPUESTO[nuevoEstado].etiqueta}.${detalle}`,
    estadoAnterior: p.estado, estadoNuevo: nuevoEstado,
    motivo: motivo || null,
    usuarioId: uid, usuarioEmail: email, fecha: marcaTiempoServidor(),
  });
  await batch.commit();
}

// ---------------------------------------------------------------------
// PDF (se arma en el navegador; nunca incluye costos ni márgenes)
// ---------------------------------------------------------------------

async function cargarLogoPres() {
  try {
    const resp = await fetch('logo-vive.png');
    const blob = await resp.blob();
    return await new Promise((res) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.onerror = () => res(null);
      fr.readAsDataURL(blob);
    });
  } catch (e) { return null; }
}

async function descargarPdfPresupuesto(p) {
  if (!window.jspdf || !window.jspdf.jsPDF) throw new Error('jspdf-no-cargado');
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const ANCHO = 210, MARGEN = 15, DER = ANCHO - MARGEN;
  const NARANJA = [242, 107, 29];
  const moneda = p.moneda;
  const logo = await cargarLogoPres();

  // Encabezado
  if (logo) doc.addImage(logo, 'PNG', MARGEN, 12, 38, 16.2);
  else { doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.text('VIVE TELECOM', MARGEN, 22); }
  doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(18);
  doc.text('PRESUPUESTO', DER, 18, { align: 'right' });
  doc.setFontSize(13); doc.setTextColor(...NARANJA);
  doc.text(p.numero, DER, 25, { align: 'right' });
  doc.setTextColor(60); doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text(`Fecha: ${fechaCortaPres(p.fechaEmision)}`, DER, 31, { align: 'right' });
  doc.text(`Válido hasta: ${fechaCortaPres(p.fechaVencimiento)}`, DER, 36, { align: 'right' });
  doc.setDrawColor(...NARANJA); doc.setLineWidth(0.8); doc.line(MARGEN, 41, DER, 41);

  // Destinatario
  let y = 49;
  doc.setTextColor(120); doc.setFontSize(8); doc.setFont('helvetica', 'bold');
  doc.text('PRESENTADO A', MARGEN, y);
  y += 5;
  doc.setTextColor(20); doc.setFontSize(12);
  doc.text(String(p.solicitanteNombre ?? ''), MARGEN, y);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(50);
  const lineasDest = [
    p.solicitanteDocumento && `RUC / CI: ${p.solicitanteDocumento}`,
    p.personaSolicita && `A la atención de: ${p.personaSolicita}`,
    p.contactoPersona && `Contacto: ${p.contactoPersona}`,
    p.solicitanteTelefono && `Teléfono: ${p.solicitanteTelefono}`,
    p.solicitanteEmail && `Correo: ${p.solicitanteEmail}`,
    p.solicitanteDireccion && `Dirección: ${p.solicitanteDireccion}`,
  ].filter(Boolean);
  lineasDest.forEach((t) => { y += 5; doc.text(String(t), MARGEN, y); });

  // Ítems
  const simbolo = moneda === 'USD' ? 'US$' : 'Gs.';
  const filas = (p.items ?? []).map((it, i) => [
    String(i + 1),
    it.descripcion,
    `${Number.isInteger(it.cantidad) ? it.cantidad : it.cantidad.toLocaleString('es-PY')}${it.unidad ? ' ' + it.unidad : ''}`,
    fmtNumeroPres(it.precioUnitario, moneda),
    it.iva === 0 ? 'Exenta' : `${it.iva} %`,
    fmtNumeroPres(subtotalLineaPres({ cantidad: it.cantidad, precioUnitario: it.precioUnitario }, moneda), moneda),
  ]);
  doc.autoTable({
    startY: y + 8,
    margin: { left: MARGEN, right: MARGEN },
    head: [['#', 'Descripción', 'Cantidad', `P. unitario (${simbolo})`, 'IVA', `Subtotal (${simbolo})`]],
    body: filas,
    theme: 'grid',
    styles: { font: 'helvetica', fontSize: 9, cellPadding: 2.2, lineColor: [210, 210, 210], textColor: [30, 30, 30] },
    headStyles: { fillColor: NARANJA, textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      0: { cellWidth: 9, halign: 'center' },
      2: { cellWidth: 24, halign: 'right' },
      3: { cellWidth: 32, halign: 'right' },
      4: { cellWidth: 17, halign: 'center' },
      5: { cellWidth: 32, halign: 'right' },
    },
  });

  // Totales
  const filasTot = [['Subtotal', fmtMontoPres(p.subtotal, moneda)]];
  if (p.iva5 > 0) filasTot.push(['IVA 5 %', fmtMontoPres(p.iva5, moneda)]);
  if (p.iva10 > 0) filasTot.push(['IVA 10 %', fmtMontoPres(p.iva10, moneda)]);
  filasTot.push(['TOTAL', fmtMontoPres(p.total, moneda)]);
  doc.autoTable({
    startY: doc.lastAutoTable.finalY + 4,
    margin: { left: 110, right: MARGEN },
    body: filasTot,
    theme: 'plain',
    styles: { fontSize: 10, cellPadding: 1.8, halign: 'right' },
    columnStyles: { 0: { halign: 'left', fontStyle: 'bold' }, 1: { halign: 'right' } },
    didParseCell: (d) => {
      if (d.row.index === filasTot.length - 1) {
        d.cell.styles.fontStyle = 'bold';
        d.cell.styles.fontSize = 12;
        d.cell.styles.fillColor = [253, 236, 224];
      }
    },
  });

  // Condiciones
  y = doc.lastAutoTable.finalY + 10;
  const bloque = (titulo, texto) => {
    if (!texto) return;
    const lineas = doc.splitTextToSize(String(texto), DER - MARGEN - 42);
    if (y + lineas.length * 5 > 262) { doc.addPage(); y = 20; }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(20);
    doc.text(titulo, MARGEN, y);
    doc.setFont('helvetica', 'normal'); doc.setTextColor(50);
    doc.text(lineas, MARGEN + 42, y);
    y += lineas.length * 5 + 2;
  };
  bloque('Validez de la oferta:', `${p.validezDias} día(s), hasta el ${fechaCortaPres(p.fechaVencimiento)}`);
  bloque('Forma de pago:', p.formaPago);
  bloque('Plazo de entrega:', p.plazoEntrega);
  bloque('Observaciones:', p.observaciones);

  // Firma
  if (y > 240) { doc.addPage(); y = 20; }
  y += 18;
  doc.setDrawColor(60); doc.setLineWidth(0.3); doc.line(MARGEN, y, MARGEN + 65, y);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(20);
  doc.text(String(p.firmanteNombre ?? ''), MARGEN, y + 5);
  doc.setFont('helvetica', 'normal'); doc.setTextColor(80);
  doc.text('Vive Telecom S.A.', MARGEN, y + 10);
  if (p.firmanteEmail) doc.text(String(p.firmanteEmail), MARGEN, y + 15);

  // Marca de agua y pie en todas las páginas
  const paginas = doc.getNumberOfPages();
  for (let i = 1; i <= paginas; i++) {
    doc.setPage(i);
    if (p.estado === 'borrador' || p.estado === 'anulado') {
      // Opacidad baja: se ve la marca pero los números siguen legibles
      doc.saveGraphicsState();
      doc.setGState(new doc.GState({ opacity: 0.1 }));
      doc.setFont('helvetica', 'bold'); doc.setFontSize(70); doc.setTextColor(90, 90, 90);
      doc.text(p.estado === 'borrador' ? 'BORRADOR' : 'ANULADO', ANCHO / 2, 160, { align: 'center', angle: 35 });
      doc.restoreGraphicsState();
    }
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(130);
    doc.text(`${p.numero} · Vive Telecom S.A.`, MARGEN, 288);
    doc.text(`Página ${i} de ${paginas}`, DER, 288, { align: 'right' });
  }

  doc.save(`Presupuesto-${p.numero}.pdf`);
}

// ---------------------------------------------------------------------
// Editor (nuevo / borrador / revisión)
// ---------------------------------------------------------------------

function lineaVaciaPres(margenGeneral) {
  return {
    clave: Math.random().toString(36).slice(2),
    descripcion: '', cantidad: '1', unidad: 'u', proveedor: '',
    costo: '', margen: margenGeneral ?? '', precio: '', iva: '10',
  };
}

function lineaDesdeGuardada(it, moneda) {
  return {
    clave: Math.random().toString(36).slice(2),
    descripcion: it.descripcion ?? '',
    cantidad: String(it.cantidad ?? '1'),
    unidad: it.unidad ?? '',
    proveedor: it.proveedor ?? '',
    costo: it.costoUnitario != null ? textoPrecioPres(it.costoUnitario, moneda) : '',
    margen: it.margenPct != null ? textoMargenPres(it.margenPct) : '',
    precio: textoPrecioPres(it.precioUnitario, moneda),
    iva: String(it.iva ?? 0),
  };
}

function EditorPresupuesto({ presupuesto, origen, clienteIdFijo, onCancelar, onGuardado }) {
  // presupuesto: borrador existente a editar. origen: presupuesto del que se
  // copia una revisión. Ninguno de los dos: presupuesto nuevo.
  const fuente = presupuesto ?? origen ?? null;
  const clientes = useClientesParaReclamo();
  const nombreFirmante = useNombreUsuarioActual();

  const [solicitanteTipo, setSolicitanteTipo] = useState(fuente?.solicitanteTipo ?? 'cliente');
  const [clienteId, setClienteId] = useState(fuente?.clienteId ?? clienteIdFijo ?? '');
  const [busquedaCliente, setBusquedaCliente] = useState('');
  const [prospecto, setProspecto] = useState({
    nombre: fuente?.solicitanteTipo === 'prospecto' ? (fuente.solicitanteNombre ?? '') : '',
    documento: fuente?.solicitanteTipo === 'prospecto' ? (fuente.solicitanteDocumento ?? '') : '',
    telefono: fuente?.solicitanteTipo === 'prospecto' ? (fuente.solicitanteTelefono ?? '') : '',
    email: fuente?.solicitanteTipo === 'prospecto' ? (fuente.solicitanteEmail ?? '') : '',
    direccion: fuente?.solicitanteTipo === 'prospecto' ? (fuente.solicitanteDireccion ?? '') : '',
  });
  const [personaSolicita, setPersonaSolicita] = useState(fuente?.personaSolicita ?? '');
  const [contactoPersona, setContactoPersona] = useState(fuente?.contactoPersona ?? '');
  const [moneda, setMoneda] = useState(fuente?.moneda ?? 'USD');
  const [fechaEmision, setFechaEmision] = useState(
    presupuesto ? inputFechaPres(fechaDeReclamo(presupuesto.fechaEmision) ?? new Date()) : inputFechaPres(new Date())
  );
  const [validezDias, setValidezDias] = useState(String(fuente?.validezDias ?? 7));
  const [formaPago, setFormaPago] = useState(fuente?.formaPago ?? '');
  const [plazoEntrega, setPlazoEntrega] = useState(fuente?.plazoEntrega ?? '');
  const [observaciones, setObservaciones] = useState(fuente?.observaciones ?? '');
  const [margenGeneral, setMargenGeneral] = useState('30');
  const [items, setItems] = useState(
    fuente?.items?.length
      ? fuente.items.map((it) => lineaDesdeGuardada(it, fuente.moneda))
      : [lineaVaciaPres('30')]
  );
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState(null);

  const clienteElegido = clientes.find((c) => c.id === clienteId);

  const coincidencias = useMemo(() => {
    const q = busquedaCliente.trim().toLowerCase();
    if (!q) return [];
    return clientes
      .filter((c) => [c.nombre, c.razonSocial, c.nombreFantasia, c.codigo, c.documento, c.ruc]
        .some((v) => v && String(v).toLowerCase().includes(q)))
      .slice(0, 8);
  }, [clientes, busquedaCliente]);

  const numericas = useMemo(() => items.map(lineaANumerica), [items]);
  const totales = useMemo(
    () => calcularTotalesPres(numericas.map((n) => ({ ...n, costoUnitario: isFinite(n.costoUnitario) ? n.costoUnitario : 0 })), moneda),
    [numericas, moneda]
  );

  const editarLinea = (clave, campo, valor) => {
    setItems((prev) => prev.map((l) => (l.clave === clave ? actualizarLineaPres(l, campo, valor, moneda) : l)));
  };

  const agregarLinea = () => setItems((prev) => [...prev, lineaVaciaPres(margenGeneral)]);
  const quitarLinea = (clave) => setItems((prev) => (prev.length > 1 ? prev.filter((l) => l.clave !== clave) : prev));

  const aplicarMargenGeneral = () => {
    if (!isFinite(leerNumeroPres(margenGeneral))) { setError('El margen general no es un número válido.'); return; }
    setError(null);
    setItems((prev) => prev.map((l) => actualizarLineaPres(l, 'margen', margenGeneral, moneda)));
  };

  const cambiarMoneda = (m) => {
    setMoneda(m);
    // Los precios se recalculan con el redondeo de la nueva moneda
    setItems((prev) => prev.map((l) => actualizarLineaPres(l, 'margen', l.margen, m)));
  };

  const validar = () => {
    if (solicitanteTipo === 'cliente' && !clienteId) return 'Elegí el cliente del presupuesto.';
    if (solicitanteTipo === 'prospecto' && !prospecto.nombre.trim()) return 'Escribí el nombre o razón social del prospecto.';
    const dias = leerNumeroPres(validezDias);
    if (!isFinite(dias) || dias < 1 || !Number.isInteger(dias)) return 'La validez debe ser un número entero de días (1 o más).';
    if (!fechaEmision) return 'Elegí la fecha de emisión.';
    for (let i = 0; i < numericas.length; i++) {
      const n = numericas[i];
      const nro = i + 1;
      if (!n.descripcion) return `Línea ${nro}: falta la descripción.`;
      if (!isFinite(n.cantidad) || n.cantidad <= 0) return `Línea ${nro}: la cantidad no es válida.`;
      if (!isFinite(n.precioUnitario) || n.precioUnitario <= 0) return `Línea ${nro}: falta el precio de venta (cargá costo y margen, o el precio directamente).`;
    }
    return null;
  };

  const guardar = async (e) => {
    e.preventDefault();
    const problema = validar();
    if (problema) { setError(problema); return; }
    setGuardando(true);
    setError(null);

    const esCliente = solicitanteTipo === 'cliente';
    const datos = armarDocumentoPresupuesto({
      solicitanteTipo,
      clienteId: esCliente ? clienteId : null,
      solicitanteNombre: esCliente ? (clienteElegido?.razonSocial || clienteElegido?.nombre || '') : prospecto.nombre.trim(),
      solicitanteDocumento: esCliente ? (clienteElegido?.ruc || clienteElegido?.documento || '') : prospecto.documento.trim(),
      solicitanteTelefono: esCliente ? (clienteElegido?.telefono || '') : prospecto.telefono.trim(),
      solicitanteEmail: esCliente ? (clienteElegido?.email || '') : prospecto.email.trim(),
      solicitanteDireccion: esCliente ? (clienteElegido?.direccion || '') : prospecto.direccion.trim(),
      personaSolicita: personaSolicita.trim(),
      contactoPersona: contactoPersona.trim(),
      moneda,
      fechaEmision,
      validezDias: leerNumeroPres(validezDias),
      formaPago: formaPago.trim(),
      plazoEntrega: plazoEntrega.trim(),
      observaciones: observaciones.trim(),
      items,
      firmanteNombre: nombreFirmante,
    });

    try {
      if (presupuesto) {
        await guardarEdicionPresupuesto(presupuesto.id, datos);
        onGuardado(presupuesto.numero, presupuesto.id);
      } else {
        const numero = await crearPresupuesto(datos, { origen });
        onGuardado(numero, null);
      }
    } catch (err) {
      const msgRevision = {
        'revision-cobrado': 'Este presupuesto ya está cobrado y no admite revisiones. Si el cliente pide algo adicional, creá un presupuesto nuevo.',
        'revision-no-ultima': `Ya existe una revisión más nueva (R${err.revMax}). Abrí la última versión para revisarla.`,
        'origen-inexistente': 'El presupuesto original ya no existe.',
      }[err.codigoPres];
      setError(msgRevision ?? (err.code === 'permission-denied'
        ? 'Sin permiso para guardar (¿rol superadmin/comercial y reglas v1.49 desplegadas?).'
        : 'No fue posible guardar el presupuesto.'));
      console.error(err);
      setGuardando(false);
    }
  };

  const tituloEditor = presupuesto ? `Editar borrador ${presupuesto.numero}` : origen ? `Nueva revisión de ${origen.numero}` : 'Nuevo presupuesto';
  const estiloInput = { width: '100%', minWidth: 0 };

  return html`
    <form onSubmit=${guardar}>
      <div class="flex items-center justify-between" style=${{ marginBottom: '16px' }}>
        <h1 style=${{ fontSize: 'var(--texto-titulo-principal)', margin: 0 }}>${tituloEditor}</h1>
        <button type="button" class="btn btn-secundario" onClick=${onCancelar} disabled=${guardando}>Cancelar</button>
      </div>

      ${error && html`<div class="login-error">${error}</div>`}
      ${!presupuesto && origen && ESTADOS_REEMPLAZABLES_PRESUPUESTO.includes(origen.estado) && html`
        <div class="card" style=${{ marginBottom: '16px', background: 'rgba(217,119,6,0.10)' }}>
          <i class="fa-solid fa-triangle-exclamation" style=${{ color: '#D97706' }}></i>
          Al guardar esta revisión, <strong>${origen.numero}</strong> pasará a <strong>Anulado</strong> (reemplazado por la nueva versión).
        </div>`}

      <div class="card" style=${{ marginBottom: '16px' }}>
        <div class="card-titulo">Para quién es</div>

        <div class="flex gap-16" style=${{ marginBottom: '12px' }}>
          <label style=${{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <input type="radio" name="tipoSol" checked=${solicitanteTipo === 'cliente'} onChange=${() => setSolicitanteTipo('cliente')} disabled=${!!clienteIdFijo} /> Cliente ya cargado
          </label>
          <label style=${{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <input type="radio" name="tipoSol" checked=${solicitanteTipo === 'prospecto'} onChange=${() => setSolicitanteTipo('prospecto')} disabled=${!!clienteIdFijo} /> Prospecto (todavía no es cliente)
          </label>
        </div>

        ${solicitanteTipo === 'cliente' && html`
          <div class="campo">
            <label>Cliente</label>
            ${clienteElegido
              ? html`
                  <div class="flex items-center justify-between">
                    <span><strong>${clienteElegido.nombre}</strong> <span class="mono texto-secundario">${clienteElegido.codigo}</span>
                      ${clienteElegido.razonSocial && html`<span class="texto-secundario"> · ${clienteElegido.razonSocial}</span>`}</span>
                    ${!clienteIdFijo && html`<button type="button" class="btn btn-secundario" style=${{ padding: '4px 10px' }} onClick=${() => { setClienteId(''); setBusquedaCliente(''); }}>Cambiar</button>`}
                  </div>`
              : html`<${React.Fragment}>
                  <input type="text" placeholder="Buscar por nombre, razón social, código, documento o RUC…" value=${busquedaCliente} onInput=${(e) => setBusquedaCliente(e.target.value)} />
                  ${coincidencias.length > 0 && html`
                    <div style=${{ border: '1px solid var(--color-borde)', borderRadius: '6px', marginTop: '4px' }}>
                      ${coincidencias.map((c) => html`
                        <div key=${c.id} style=${{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid var(--color-borde)' }} onClick=${() => setClienteId(c.id)}>
                          ${c.nombre} <span class="mono texto-secundario">${c.codigo}</span>
                          ${c.razonSocial && html`<span class="texto-secundario"> · ${c.razonSocial}</span>`}
                        </div>`)}
                    </div>`}
                  ${busquedaCliente.trim() && coincidencias.length === 0 && html`<div class="texto-secundario" style=${{ marginTop: '4px' }}>Sin coincidencias.</div>`}<//>`}
          </div>`}

        ${solicitanteTipo === 'prospecto' && html`
          <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
            <div class="campo" style=${{ flex: '2 1 260px' }}>
              <label>Nombre o razón social</label>
              <input type="text" value=${prospecto.nombre} onInput=${(e) => setProspecto({ ...prospecto, nombre: e.target.value })} />
            </div>
            <div class="campo" style=${{ flex: '1 1 160px' }}>
              <label>RUC / CI (opcional)</label>
              <input type="text" value=${prospecto.documento} onInput=${(e) => setProspecto({ ...prospecto, documento: e.target.value })} />
            </div>
            <div class="campo" style=${{ flex: '1 1 160px' }}>
              <label>Teléfono (opcional)</label>
              <input type="text" value=${prospecto.telefono} onInput=${(e) => setProspecto({ ...prospecto, telefono: e.target.value })} />
            </div>
            <div class="campo" style=${{ flex: '1 1 200px' }}>
              <label>Correo (opcional)</label>
              <input type="text" value=${prospecto.email} onInput=${(e) => setProspecto({ ...prospecto, email: e.target.value })} />
            </div>
            <div class="campo" style=${{ flex: '2 1 260px' }}>
              <label>Dirección (opcional)</label>
              <input type="text" value=${prospecto.direccion} onInput=${(e) => setProspecto({ ...prospecto, direccion: e.target.value })} />
            </div>
          </div>`}

        <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
          <div class="campo" style=${{ flex: '1 1 240px', marginBottom: 0 }}>
            <label>Persona que solicitó el presupuesto</label>
            <input type="text" value=${personaSolicita} onInput=${(e) => setPersonaSolicita(e.target.value)} placeholder="ej: Ing. Carlos Benítez (compras)" />
          </div>
          <div class="campo" style=${{ flex: '1 1 200px', marginBottom: 0 }}>
            <label>Contacto de esa persona (opcional)</label>
            <input type="text" value=${contactoPersona} onInput=${(e) => setContactoPersona(e.target.value)} placeholder="teléfono o correo" />
          </div>
        </div>
      </div>

      <div class="card" style=${{ marginBottom: '16px' }}>
        <div class="card-titulo">Condiciones</div>
        <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
          <div class="campo" style=${{ flex: '1 1 180px' }}>
            <label>Moneda</label>
            <select value=${moneda} onChange=${(e) => cambiarMoneda(e.target.value)}>
              ${Object.entries(MONEDAS_PRESUPUESTO).map(([v, t]) => html`<option key=${v} value=${v}>${t}</option>`)}
            </select>
          </div>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Fecha de emisión</label>
            <input type="date" value=${fechaEmision} onInput=${(e) => setFechaEmision(e.target.value)} />
          </div>
          <div class="campo" style=${{ flex: '1 1 140px' }}>
            <label>Validez (días)</label>
            <input type="text" inputMode="numeric" value=${validezDias} onInput=${(e) => setValidezDias(e.target.value)} />
          </div>
          <div class="campo" style=${{ flex: '2 1 260px' }}>
            <label>Forma de pago</label>
            <input type="text" value=${formaPago} onInput=${(e) => setFormaPago(e.target.value)} placeholder="ej: 50 % anticipo, saldo contra entrega" />
          </div>
          <div class="campo" style=${{ flex: '2 1 260px' }}>
            <label>Plazo de entrega</label>
            <input type="text" value=${plazoEntrega} onInput=${(e) => setPlazoEntrega(e.target.value)} placeholder="ej: 10 días hábiles" />
          </div>
        </div>
        <div class="campo" style=${{ marginBottom: 0 }}>
          <label>Observaciones (salen en el PDF)</label>
          <textarea rows="2" value=${observaciones} onInput=${(e) => setObservaciones(e.target.value)}></textarea>
        </div>
      </div>

      <div class="card" style=${{ marginBottom: '16px' }}>
        <div class="flex items-center justify-between gap-16" style=${{ flexWrap: 'wrap', marginBottom: '8px' }}>
          <div class="card-titulo" style=${{ margin: 0 }}>Productos</div>
          <div class="flex items-center gap-8">
            <span class="texto-secundario">Margen general %</span>
            <input type="text" inputMode="decimal" value=${margenGeneral} onInput=${(e) => setMargenGeneral(e.target.value)} style=${{ width: '70px' }} />
            <button type="button" class="btn btn-secundario" onClick=${aplicarMargenGeneral}>Aplicar a todas las líneas</button>
          </div>
        </div>
        <div class="texto-secundario" style=${{ marginBottom: '8px', fontSize: 'var(--texto-etiqueta)' }}>
          Precio de venta = costo + margen sobre el costo. Podés cambiar el margen de cada línea, o escribir el precio y el margen se calcula. Costo y margen son internos y no salen en el PDF. El IVA se suma sobre el precio de cada línea según lo que elijas.
        </div>

        <div style=${{ overflowX: 'auto' }}>
          <table style=${{ width: '100%', borderCollapse: 'collapse', minWidth: '1000px' }}>
            <thead>
              <tr style=${{ borderBottom: '1px solid var(--color-borde)', textAlign: 'left' }}>
                <th style=${estiloTh}>Descripción</th>
                <th style=${estiloTh}>Cant.</th>
                <th style=${estiloTh}>Unid.</th>
                <th style=${estiloTh}>Proveedor</th>
                <th style=${estiloTh}>Costo unit.</th>
                <th style=${estiloTh}>Margen %</th>
                <th style=${estiloTh}>Precio unit.</th>
                <th style=${estiloTh}>IVA</th>
                <th style=${{ ...estiloTh, textAlign: 'right' }}>Subtotal</th>
                <th style=${estiloTh}></th>
              </tr>
            </thead>
            <tbody>
              ${items.map((l, i) => html`
                <tr key=${l.clave} style=${{ borderBottom: '1px solid var(--color-borde)', verticalAlign: 'top' }}>
                  <td style=${{ padding: '6px 4px', minWidth: '220px' }}><input type="text" style=${estiloInput} value=${l.descripcion} onInput=${(e) => editarLinea(l.clave, 'descripcion', e.target.value)} placeholder="Producto o servicio" /></td>
                  <td style=${{ padding: '6px 4px', width: '70px' }}><input type="text" inputMode="decimal" style=${estiloInput} value=${l.cantidad} onInput=${(e) => editarLinea(l.clave, 'cantidad', e.target.value)} /></td>
                  <td style=${{ padding: '6px 4px', width: '70px' }}><input type="text" style=${estiloInput} value=${l.unidad} onInput=${(e) => editarLinea(l.clave, 'unidad', e.target.value)} /></td>
                  <td style=${{ padding: '6px 4px', width: '130px' }}><input type="text" style=${estiloInput} value=${l.proveedor} onInput=${(e) => editarLinea(l.clave, 'proveedor', e.target.value)} /></td>
                  <td style=${{ padding: '6px 4px', width: '110px' }}><input type="text" inputMode="decimal" style=${estiloInput} value=${l.costo} onInput=${(e) => editarLinea(l.clave, 'costo', e.target.value)} /></td>
                  <td style=${{ padding: '6px 4px', width: '80px' }}><input type="text" inputMode="decimal" style=${estiloInput} value=${l.margen} onInput=${(e) => editarLinea(l.clave, 'margen', e.target.value)} /></td>
                  <td style=${{ padding: '6px 4px', width: '110px' }}><input type="text" inputMode="decimal" style=${estiloInput} value=${l.precio} onInput=${(e) => editarLinea(l.clave, 'precio', e.target.value)} /></td>
                  <td style=${{ padding: '6px 4px', width: '90px' }}>
                    <select style=${estiloInput} value=${l.iva} onChange=${(e) => editarLinea(l.clave, 'iva', e.target.value)}>
                      ${TASAS_IVA_PRESUPUESTO.map((t) => html`<option key=${t.valor} value=${String(t.valor)}>${t.etiqueta}</option>`)}
                    </select>
                  </td>
                  <td style=${{ padding: '10px 4px', textAlign: 'right', whiteSpace: 'nowrap' }} class="mono">${fmtNumeroPres(subtotalLineaPres(numericas[i], moneda), moneda)}</td>
                  <td style=${{ padding: '6px 4px' }}><button type="button" class="btn btn-secundario" style=${{ padding: '4px 8px' }} onClick=${() => quitarLinea(l.clave)} disabled=${items.length === 1} title="Quitar línea"><i class="fa-solid fa-xmark"></i></button></td>
                </tr>`)}
            </tbody>
          </table>
        </div>
        <div style=${{ marginTop: '10px' }}>
          <button type="button" class="btn btn-secundario" onClick=${agregarLinea}><i class="fa-solid fa-plus"></i> Agregar línea</button>
        </div>

        <div style=${{ marginTop: '16px', marginLeft: 'auto', maxWidth: '360px' }}>
          <div class="flex justify-between"><span class="texto-secundario">Subtotal</span><span class="mono">${fmtMontoPres(totales.subtotal, moneda)}</span></div>
          ${totales.iva5 > 0 && html`<div class="flex justify-between"><span class="texto-secundario">IVA 5 %</span><span class="mono">${fmtMontoPres(totales.iva5, moneda)}</span></div>`}
          ${totales.iva10 > 0 && html`<div class="flex justify-between"><span class="texto-secundario">IVA 10 %</span><span class="mono">${fmtMontoPres(totales.iva10, moneda)}</span></div>`}
          <div class="flex justify-between" style=${{ fontWeight: 700, fontSize: '18px', borderTop: '1px solid var(--color-borde)', marginTop: '6px', paddingTop: '6px' }}><span>TOTAL</span><span class="mono">${fmtMontoPres(totales.total, moneda)}</span></div>
          <div class="texto-secundario" style=${{ marginTop: '8px', fontSize: 'var(--texto-etiqueta)' }}>
            Interno: costo ${fmtMontoPres(totales.costoTotal, moneda)} · ganancia ${fmtMontoPres(totales.ganancia, moneda)} (${totales.margenVentaPct.toFixed(1)} % de la venta)
          </div>
        </div>
      </div>

      <div class="flex justify-between">
        <span class="texto-secundario">Firma el PDF: ${nombreFirmante || '—'}</span>
        <div class="flex gap-8">
          <button type="button" class="btn btn-secundario" onClick=${onCancelar} disabled=${guardando}>Cancelar</button>
          <button type="submit" class="btn btn-principal" disabled=${guardando}>${guardando ? 'Guardando…' : presupuesto ? 'Guardar cambios' : 'Guardar como borrador'}</button>
        </div>
      </div>
    </form>
  `;
}

// ---------------------------------------------------------------------
// Detalle del presupuesto
// ---------------------------------------------------------------------

function useHistorialPresupuesto(id) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const unsub = db.collection('presupuestos').doc(id).collection('historial').orderBy('fecha', 'asc').onSnapshot(
      (snap) => setItems(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (err) => console.error(err)
    );
    return unsub;
  }, [id]);
  return items;
}

function DetallePresupuesto({ presupuestoId, rol, volver, navegarACliente }) {
  const [p, setP] = useState(undefined);
  const historial = useHistorialPresupuesto(presupuestoId);
  const [verCostos, setVerCostos] = useState(true);
  const [editando, setEditando] = useState(false);
  const [revisando, setRevisando] = useState(false);
  const [mensaje, setMensaje] = useState(null);

  const [nuevoEstado, setNuevoEstado] = useState('');
  const [motivo, setMotivo] = useState('');
  const [formaCobro, setFormaCobro] = useState('efectivo');
  const [nroTransferencia, setNroTransferencia] = useState('');
  const [montoCobro, setMontoCobro] = useState('');
  const [fechaCobro, setFechaCobro] = useState(inputFechaPres(new Date()));
  const [trabajando, setTrabajando] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    const unsub = db.collection('presupuestos').doc(presupuestoId).onSnapshot(
      (doc) => setP(doc.exists ? { id: doc.id, ...doc.data() } : null),
      (err) => { console.error(err); setP(null); }
    );
    return unsub;
  }, [presupuestoId]);

  useEffect(() => {
    if (p && nuevoEstado === 'cobrado' && !montoCobro) setMontoCobro(textoPrecioPres(p.total, p.moneda));
  }, [nuevoEstado, p]);

  if (!puedeGestionarPresupuestos(rol)) return html`<p class="texto-secundario">Sin permiso.</p>`;
  if (p === undefined) return html`<div class="texto-secundario">Cargando presupuesto…</div>`;
  if (p === null) {
    return html`<div><button class="btn btn-secundario" onClick=${volver}>← Volver</button><p class="texto-secundario" style=${{ marginTop: '16px' }}>El presupuesto no existe o no tenés permiso para verlo.</p></div>`;
  }

  if (editando) {
    return html`<${EditorPresupuesto} presupuesto=${p} onCancelar=${() => setEditando(false)} onGuardado=${() => { setEditando(false); setMensaje('Cambios guardados.'); }} />`;
  }
  if (revisando) {
    return html`<${EditorPresupuesto} origen=${p} onCancelar=${() => setRevisando(false)} onGuardado=${(numero) => { setRevisando(false); setMensaje(`Se creó la revisión ${numero} como borrador. Buscala en el listado.`); volver(); }} />`;
  }

  const moneda = p.moneda;
  const siguientes = TRANSICIONES_PRESUPUESTO[p.estado] ?? [];
  const vencido = presupuestoVencido(p);

  const aplicarEstado = async () => {
    if (!nuevoEstado) return;
    setError(null);
    const texto = motivo.trim();
    if (MOTIVO_OBLIGATORIO_PRESUPUESTO.includes(nuevoEstado) && !texto) {
      setError(nuevoEstado === 'rechazado' ? 'Escribí el motivo del rechazo.' : 'Escribí el motivo de la anulación.');
      return;
    }
    let cobro = null;
    if (nuevoEstado === 'cobrado') {
      const monto = leerNumeroPres(montoCobro);
      if (!isFinite(monto) || monto <= 0) { setError('El monto cobrado no es válido.'); return; }
      if (formaCobro === 'transferencia' && !nroTransferencia.trim()) { setError('Escribí el número de transferencia.'); return; }
      if (!fechaCobro) { setError('Elegí la fecha del cobro.'); return; }
      cobro = {
        forma: formaCobro,
        numeroTransferencia: formaCobro === 'transferencia' ? nroTransferencia.trim() : null,
        monto,
        moneda,
        fecha: firebase.firestore.Timestamp.fromDate(fechaDesdeInputPres(fechaCobro)),
      };
    }
    setTrabajando(true);
    try {
      await cambiarEstadoPresupuesto(p, nuevoEstado, texto, cobro);
      setNuevoEstado(''); setMotivo(''); setNroTransferencia(''); setMontoCobro('');
      setMensaje(null);
    } catch (err) {
      setError(err.code === 'permission-denied' ? 'Sin permiso para este cambio.' : 'No fue posible cambiar el estado.');
      console.error(err);
    } finally { setTrabajando(false); }
  };

  const bajarPdf = async () => {
    setError(null);
    try { await descargarPdfPresupuesto(p); }
    catch (err) {
      setError(err.message === 'jspdf-no-cargado'
        ? 'No se pudo cargar el generador de PDF. Revisá la conexión a internet y recargá la página (Ctrl+F5).'
        : 'No fue posible generar el PDF.');
      console.error(err);
    }
  };

  return html`
    <div>
      <div class="flex items-center justify-between gap-16" style=${{ marginBottom: '16px', flexWrap: 'wrap' }}>
        <button class="btn btn-secundario" onClick=${volver}><i class="fa-solid fa-arrow-left"></i> Volver</button>
        <div class="flex items-center gap-8" style=${{ flexWrap: 'wrap' }}>
          <button class="btn btn-principal" onClick=${bajarPdf}><i class="fa-solid fa-file-pdf"></i> Descargar PDF</button>
          ${p.estado === 'borrador' && html`<button class="btn btn-secundario" onClick=${() => setEditando(true)}><i class="fa-solid fa-pen"></i> Editar</button>`}
          ${p.estado !== 'borrador' && p.estado !== 'cobrado' && html`<button class="btn btn-secundario" onClick=${() => setRevisando(true)}><i class="fa-solid fa-code-branch"></i> Nueva revisión</button>`}
          <${EtiquetaEstadoPresupuesto} estado=${p.estado} />
        </div>
      </div>

      ${mensaje && html`<div class="card" style=${{ marginBottom: '16px', color: 'var(--estado-activo)' }}>${mensaje}</div>`}
      ${error && html`<div class="login-error">${error}</div>`}
      ${vencido && html`<div class="card" style=${{ marginBottom: '16px', borderLeft: '4px solid var(--estado-pendiente)' }}>Este presupuesto está <strong>vencido</strong> (validez hasta el ${fechaCortaPres(p.fechaVencimiento)}) y sigue sin respuesta.</div>`}

      <div class="card" style=${{ marginBottom: '16px' }}>
        <div class="mono texto-secundario">${p.numero}${p.origenId ? ' · revisión' : ''}</div>
        <h1 style=${{ fontSize: 'var(--texto-titulo-principal)', margin: '4px 0 12px' }}>${p.solicitanteNombre}</h1>
        <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
          <div style=${{ flex: '1 1 200px' }}>
            <div class="texto-secundario">Solicitante</div>
            <div>${p.solicitanteTipo === 'cliente'
              ? html`<span style=${{ cursor: navegarACliente ? 'pointer' : 'default', fontWeight: 500 }} onClick=${() => navegarACliente && p.clienteId && navegarACliente(p.clienteId)}>Cliente cargado ${navegarACliente && html`<i class="fa-solid fa-arrow-up-right-from-square texto-secundario"></i>`}</span>`
              : 'Prospecto'}</div>
          </div>
          <div style=${{ flex: '1 1 200px' }}>
            <div class="texto-secundario">Persona que lo solicitó</div>
            <div>${p.personaSolicita ?? '—'}${p.contactoPersona ? html`<span class="texto-secundario" style=${{ marginLeft: '6px' }}>· ${p.contactoPersona}</span>` : ''}</div>
          </div>
          <div style=${{ flex: '1 1 160px' }}>
            <div class="texto-secundario">Emisión</div>
            <div>${fechaCortaPres(p.fechaEmision)}</div>
          </div>
          <div style=${{ flex: '1 1 160px' }}>
            <div class="texto-secundario">Válido hasta</div>
            <div>${fechaCortaPres(p.fechaVencimiento)} <span class="texto-secundario">(${p.validezDias} días)</span></div>
          </div>
          <div style=${{ flex: '1 1 200px' }}>
            <div class="texto-secundario">Firma</div>
            <div>${p.firmanteNombre ?? '—'}</div>
          </div>
        </div>
        ${(p.formaPago || p.plazoEntrega || p.observaciones) && html`
          <div class="flex gap-16" style=${{ flexWrap: 'wrap', marginTop: '12px' }}>
            ${p.formaPago && html`<div style=${{ flex: '1 1 220px' }}><div class="texto-secundario">Forma de pago</div><div>${p.formaPago}</div></div>`}
            ${p.plazoEntrega && html`<div style=${{ flex: '1 1 220px' }}><div class="texto-secundario">Plazo de entrega</div><div>${p.plazoEntrega}</div></div>`}
            ${p.observaciones && html`<div style=${{ flex: '2 1 300px' }}><div class="texto-secundario">Observaciones</div><div style=${{ whiteSpace: 'pre-wrap' }}>${p.observaciones}</div></div>`}
          </div>`}
        ${p.cobro && html`
          <div style=${{ marginTop: '12px', padding: '10px 12px', background: 'rgba(25,135,84,0.08)', borderRadius: '6px' }}>
            <div class="texto-secundario">Cobro registrado</div>
            <div>${fmtMontoPres(p.cobro.monto, p.moneda)} · ${p.cobro.forma === 'transferencia' ? `Transferencia Nº ${p.cobro.numeroTransferencia}` : 'Efectivo'} · ${fechaCortaPres(p.cobro.fecha)}</div>
          </div>`}
      </div>

      <div class="card" style=${{ marginBottom: '16px' }}>
        <div class="flex items-center justify-between" style=${{ marginBottom: '8px' }}>
          <div class="card-titulo" style=${{ margin: 0 }}>Productos (${(p.items ?? []).length})</div>
          <label style=${{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <input type="checkbox" checked=${verCostos} onChange=${(e) => setVerCostos(e.target.checked)} /> Mostrar costos y márgenes
          </label>
        </div>
        <div style=${{ overflowX: 'auto' }}>
          <table style=${{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style=${{ borderBottom: '1px solid var(--color-borde)', textAlign: 'left' }}>
                <th style=${estiloTh}>Descripción</th>
                <th style=${estiloTh}>Cant.</th>
                ${verCostos && html`<${React.Fragment}><th style=${estiloTh}>Proveedor</th><th style=${{ ...estiloTh, textAlign: 'right' }}>Costo</th><th style=${{ ...estiloTh, textAlign: 'right' }}>Margen</th><//>`}
                <th style=${{ ...estiloTh, textAlign: 'right' }}>Precio unit.</th>
                <th style=${estiloTh}>IVA</th>
                <th style=${{ ...estiloTh, textAlign: 'right' }}>Subtotal</th>
              </tr>
            </thead>
            <tbody>
              ${(p.items ?? []).map((it, i) => html`
                <tr key=${i} style=${{ borderBottom: '1px solid var(--color-borde)' }}>
                  <td style=${estiloTd}>${it.descripcion}</td>
                  <td style=${estiloTd}>${it.cantidad} ${it.unidad ?? ''}</td>
                  ${verCostos && html`<${React.Fragment}>
                    <td style=${estiloTd} class="texto-secundario">${it.proveedor ?? '—'}</td>
                    <td style=${{ ...estiloTd, textAlign: 'right' }} class="mono texto-secundario">${it.costoUnitario != null ? fmtNumeroPres(it.costoUnitario, moneda) : '—'}</td>
                    <td style=${{ ...estiloTd, textAlign: 'right' }} class="mono texto-secundario">${it.margenPct != null ? `${textoMargenPres(it.margenPct)} %` : '—'}</td><//>`}
                  <td style=${{ ...estiloTd, textAlign: 'right' }} class="mono">${fmtNumeroPres(it.precioUnitario, moneda)}</td>
                  <td style=${estiloTd}>${it.iva === 0 ? 'Exenta' : `${it.iva} %`}</td>
                  <td style=${{ ...estiloTd, textAlign: 'right' }} class="mono">${fmtNumeroPres(subtotalLineaPres({ cantidad: it.cantidad, precioUnitario: it.precioUnitario }, moneda), moneda)}</td>
                </tr>`)}
            </tbody>
          </table>
        </div>
        <div style=${{ marginTop: '12px', marginLeft: 'auto', maxWidth: '360px' }}>
          <div class="flex justify-between"><span class="texto-secundario">Subtotal</span><span class="mono">${fmtMontoPres(p.subtotal, moneda)}</span></div>
          ${p.iva5 > 0 && html`<div class="flex justify-between"><span class="texto-secundario">IVA 5 %</span><span class="mono">${fmtMontoPres(p.iva5, moneda)}</span></div>`}
          ${p.iva10 > 0 && html`<div class="flex justify-between"><span class="texto-secundario">IVA 10 %</span><span class="mono">${fmtMontoPres(p.iva10, moneda)}</span></div>`}
          <div class="flex justify-between" style=${{ fontWeight: 700, fontSize: '18px', borderTop: '1px solid var(--color-borde)', marginTop: '6px', paddingTop: '6px' }}><span>TOTAL</span><span class="mono">${fmtMontoPres(p.total, moneda)}</span></div>
          ${verCostos && html`<div class="texto-secundario" style=${{ marginTop: '8px', fontSize: 'var(--texto-etiqueta)' }}>Interno: costo ${fmtMontoPres(p.costoTotal, moneda)} · ganancia ${fmtMontoPres(p.ganancia, moneda)}</div>`}
        </div>
      </div>

      ${siguientes.length > 0 && html`
        <div class="card" style=${{ marginBottom: '16px' }}>
          <div class="card-titulo">Cambiar estado</div>
          <div class="flex gap-16" style=${{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div class="campo" style=${{ flex: '0 1 200px', marginBottom: 0 }}>
              <label>Nuevo estado</label>
              <select value=${nuevoEstado} onChange=${(e) => { setNuevoEstado(e.target.value); setError(null); }}>
                <option value="">— Elegir —</option>
                ${siguientes.map((e) => html`<option key=${e} value=${e}>${ESTADOS_PRESUPUESTO[e].etiqueta}</option>`)}
              </select>
            </div>
            <div class="campo" style=${{ flex: '1 1 300px', marginBottom: 0 }}>
              <label>${MOTIVO_OBLIGATORIO_PRESUPUESTO.includes(nuevoEstado) ? 'Motivo (obligatorio)' : 'Motivo o comentario (opcional)'}</label>
              <input type="text" value=${motivo} onInput=${(e) => setMotivo(e.target.value)} placeholder="ej: enviado por WhatsApp a Carlos / el cliente consiguió mejor precio" />
            </div>
          </div>

          ${nuevoEstado === 'cobrado' && html`
            <div class="flex gap-16" style=${{ flexWrap: 'wrap', alignItems: 'flex-end', marginTop: '12px' }}>
              <div class="campo" style=${{ flex: '0 1 200px', marginBottom: 0 }}>
                <label>Forma de cobro</label>
                <select value=${formaCobro} onChange=${(e) => setFormaCobro(e.target.value)}>
                  <option value="efectivo">Efectivo</option>
                  <option value="transferencia">Transferencia</option>
                </select>
              </div>
              ${formaCobro === 'transferencia' && html`
                <div class="campo" style=${{ flex: '1 1 200px', marginBottom: 0 }}>
                  <label>Número de transferencia</label>
                  <input type="text" value=${nroTransferencia} onInput=${(e) => setNroTransferencia(e.target.value)} />
                </div>`}
              <div class="campo" style=${{ flex: '0 1 180px', marginBottom: 0 }}>
                <label>Monto cobrado (${moneda === 'USD' ? 'US$' : 'Gs.'})</label>
                <input type="text" inputMode="decimal" value=${montoCobro} onInput=${(e) => setMontoCobro(e.target.value)} />
              </div>
              <div class="campo" style=${{ flex: '0 1 170px', marginBottom: 0 }}>
                <label>Fecha del cobro</label>
                <input type="date" value=${fechaCobro} onInput=${(e) => setFechaCobro(e.target.value)} />
              </div>
            </div>`}

          <div style=${{ marginTop: '12px' }}>
            <button class="btn btn-principal" onClick=${aplicarEstado} disabled=${trabajando || !nuevoEstado}>${trabajando ? 'Guardando…' : 'Aplicar cambio'}</button>
          </div>
        </div>`}

      <div class="card">
        <div class="card-titulo">Historial (${historial.length})</div>
        ${historial.slice().reverse().map((h) => html`
          <div key=${h.id} style=${{ padding: '10px 0', borderTop: '1px solid var(--color-borde)' }}>
            <div>${h.texto}</div>
            ${h.motivo && html`<div style=${{ marginTop: '2px' }}><span class="texto-secundario">Motivo:</span> ${h.motivo}</div>`}
            <div class="texto-secundario" style=${{ fontSize: 'var(--texto-etiqueta)' }}>${fmtFechaHoraReclamo(h.fecha)} · ${h.usuarioEmail ?? h.usuarioId}</div>
          </div>`)}
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------
// Fila (lista global y tarjeta de la ficha)
// ---------------------------------------------------------------------

function FilaPresupuesto({ p, onClick }) {
  const vencido = presupuestoVencido(p);
  return html`
    <tr style=${{ borderBottom: '1px solid var(--color-borde)', cursor: 'pointer' }} onClick=${onClick}>
      <td style=${estiloTd} class="mono">${p.numero}</td>
      <td style=${estiloTd}>${fechaCortaPres(p.fechaEmision)}</td>
      <td style=${estiloTd}>
        <div>${p.solicitanteNombre}${p.solicitanteTipo === 'prospecto' ? html`<span class="texto-secundario" style=${{ marginLeft: '6px' }}>(prospecto)</span>` : ''}</div>
        ${p.personaSolicita && html`<div class="texto-secundario">Atn.: ${p.personaSolicita}</div>`}
      </td>
      <td style=${{ ...estiloTd, textAlign: 'right', whiteSpace: 'nowrap' }} class="mono">${fmtMontoPres(p.total, p.moneda)}</td>
      <td style=${estiloTd}>
        <${EtiquetaEstadoPresupuesto} estado=${p.estado} />
        ${vencido && html`<div style=${{ color: 'var(--estado-pendiente)', fontWeight: 600, fontSize: 'var(--texto-etiqueta)' }}>Vencido</div>`}
      </td>
      <td style=${estiloTd} class="texto-secundario">${p.estado === 'enviado' ? fechaCortaPres(p.fechaVencimiento) : '—'}</td>
      <td style=${estiloTd} class="texto-secundario">${p.firmanteNombre ?? '—'}</td>
    </tr>
  `;
}

function CabeceraTablaPresupuestos() {
  return html`
    <thead>
      <tr style=${{ borderBottom: '1px solid var(--color-borde)', textAlign: 'left' }}>
        <th style=${estiloTh}>Número</th>
        <th style=${estiloTh}>Fecha</th>
        <th style=${estiloTh}>Para</th>
        <th style=${{ ...estiloTh, textAlign: 'right' }}>Total</th>
        <th style=${estiloTh}>Estado</th>
        <th style=${estiloTh}>Vence</th>
        <th style=${estiloTh}>Firma</th>
      </tr>
    </thead>
  `;
}

// ---------------------------------------------------------------------
// Tarjeta en la ficha del cliente
// ---------------------------------------------------------------------

function TarjetaPresupuestosCliente({ clienteId, rol, navegarACliente }) {
  const filas = usePresupuestosCliente(clienteId);
  const [vista, setVista] = useState(null); // null | 'nuevo' | id
  const [creado, setCreado] = useState(null);

  if (!puedeGestionarPresupuestos(rol)) return null;

  if (vista === 'nuevo') {
    return html`<div style=${{ marginBottom: '16px' }}>
      <${EditorPresupuesto} clienteIdFijo=${clienteId} onCancelar=${() => setVista(null)} onGuardado=${(n) => { setVista(null); setCreado(n); }} />
    </div>`;
  }
  if (vista) {
    return html`<div style=${{ marginBottom: '16px' }}><${DetallePresupuesto} presupuestoId=${vista} rol=${rol} volver=${() => setVista(null)} /></div>`;
  }

  const abiertos = filas.filter((x) => ['borrador', 'enviado', 'aprobado'].includes(x.estado)).length;
  return html`
    <div class="card" style=${{ padding: 0, marginBottom: '16px' }}>
      <div class="flex items-center justify-between" style=${{ padding: '16px' }}>
        <div class="card-titulo" style=${{ margin: 0 }}>Presupuestos (${filas.length}${abiertos > 0 ? ` · ${abiertos} en curso` : ''})</div>
        <button class="btn btn-secundario" onClick=${() => { setCreado(null); setVista('nuevo'); }}><i class="fa-solid fa-plus"></i> Nuevo presupuesto</button>
      </div>
      ${creado && html`<div style=${{ padding: '0 16px 12px', color: 'var(--estado-activo)' }}>Presupuesto ${creado} creado como borrador.</div>`}
      ${filas.length === 0
        ? html`<p class="texto-secundario" style=${{ padding: '0 16px 16px', margin: 0 }}>Este cliente no tiene presupuestos.</p>`
        : html`<table style=${{ width: '100%', borderCollapse: 'collapse' }}>
            <${CabeceraTablaPresupuestos} />
            <tbody>${filas.map((x) => html`<${FilaPresupuesto} key=${x.id} p=${x} onClick=${() => setVista(x.id)} />`)}</tbody>
          </table>`}
    </div>
  `;
}

// ---------------------------------------------------------------------
// Módulo global
// ---------------------------------------------------------------------

function ModuloPresupuestos({ rol, navegarACliente }) {
  const [limite, setLimite] = useState(300);
  const { presupuestos, cargando, error } = usePresupuestosGlobal(limite);
  const [filtroEstado, setFiltroEstado] = useState('en_curso');
  const [busqueda, setBusqueda] = useState('');
  const [vista, setVista] = useState(null); // null | 'nuevo' | id
  const [creado, setCreado] = useState(null);

  const resumen = useMemo(() => {
    const r = { borradores: 0, enviados: 0, vencidos: 0, aprobados: 0, cobrados: 0, montoAprobado: {} };
    presupuestos.forEach((x) => {
      if (x.estado === 'borrador') r.borradores += 1;
      if (x.estado === 'enviado') { r.enviados += 1; if (presupuestoVencido(x)) r.vencidos += 1; }
      if (x.estado === 'aprobado') {
        r.aprobados += 1;
        r.montoAprobado[x.moneda] = (r.montoAprobado[x.moneda] ?? 0) + (x.total ?? 0);
      }
      if (x.estado === 'cobrado') r.cobrados += 1;
    });
    return r;
  }, [presupuestos]);

  const filtrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return presupuestos.filter((x) => {
      if (filtroEstado === 'en_curso' && !['borrador', 'enviado', 'aprobado'].includes(x.estado)) return false;
      if (filtroEstado === 'vencidos' && !presupuestoVencido(x)) return false;
      if (!['en_curso', 'todos', 'vencidos'].includes(filtroEstado) && x.estado !== filtroEstado) return false;
      if (q && ![x.numero, x.solicitanteNombre, x.personaSolicita, x.firmanteNombre]
        .some((v) => v && String(v).toLowerCase().includes(q))) return false;
      return true;
    });
  }, [presupuestos, filtroEstado, busqueda]);

  if (!puedeGestionarPresupuestos(rol)) {
    return html`<div class="card"><p class="texto-secundario" style=${{ margin: 0 }}>El módulo de presupuestos está disponible solo para los roles superadmin y comercial.</p></div>`;
  }

  if (vista === 'nuevo') {
    return html`<${EditorPresupuesto} onCancelar=${() => setVista(null)} onGuardado=${(n) => { setVista(null); setCreado(n); }} />`;
  }
  if (vista) {
    return html`<${DetallePresupuesto} presupuestoId=${vista} rol=${rol} volver=${() => setVista(null)} navegarACliente=${navegarACliente} />`;
  }

  const montoAprobadoTexto = Object.entries(resumen.montoAprobado).map(([m, v]) => fmtMontoPres(v, m)).join(' · ');

  return html`
    <div>
      <div class="flex items-center justify-between gap-16" style=${{ marginBottom: '16px' }}>
        <h1 style=${{ fontSize: 'var(--texto-titulo-principal)', margin: 0 }}>Presupuestos</h1>
        <button class="btn btn-principal" onClick=${() => { setCreado(null); setVista('nuevo'); }}><i class="fa-solid fa-plus"></i> Nuevo presupuesto</button>
      </div>

      ${creado && html`<div class="card" style=${{ marginBottom: '16px', color: 'var(--estado-activo)' }}>Presupuesto ${creado} creado como borrador. Abrilo para descargar el PDF o marcarlo como enviado.</div>`}

      <div class="flex gap-16" style=${{ flexWrap: 'wrap', marginBottom: '16px' }}>
        <${TarjetaResumenReclamo} titulo="Borradores" valor=${resumen.borradores} activa=${filtroEstado === 'borrador'} onClick=${() => setFiltroEstado('borrador')} />
        <${TarjetaResumenReclamo} titulo="Enviados (sin respuesta)" valor=${resumen.enviados} activa=${filtroEstado === 'enviado'} onClick=${() => setFiltroEstado('enviado')} />
        <${TarjetaResumenReclamo} titulo="Vencidos sin respuesta" valor=${resumen.vencidos} color=${resumen.vencidos > 0 ? 'var(--estado-pendiente)' : undefined} activa=${filtroEstado === 'vencidos'} onClick=${() => setFiltroEstado('vencidos')} />
        <${TarjetaResumenReclamo} titulo="Aprobados por cobrar" valor=${resumen.aprobados} activa=${filtroEstado === 'aprobado'} onClick=${() => setFiltroEstado('aprobado')} />
        <${TarjetaResumenReclamo} titulo="Cobrados" valor=${resumen.cobrados} activa=${filtroEstado === 'cobrado'} onClick=${() => setFiltroEstado('cobrado')} />
      </div>
      ${montoAprobadoTexto && html`<div class="texto-secundario" style=${{ marginBottom: '12px' }}>Por cobrar (aprobados): <strong>${montoAprobadoTexto}</strong></div>`}

      <div class="card" style=${{ marginBottom: '16px' }}>
        <div class="flex gap-16" style=${{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div class="campo" style=${{ flex: '1 1 240px', marginBottom: 0 }}>
            <label>Buscar</label>
            <input type="text" placeholder="Número, cliente, persona que solicitó o firmante…" value=${busqueda} onInput=${(e) => setBusqueda(e.target.value)} />
          </div>
          <div class="campo" style=${{ flex: '0 1 220px', marginBottom: 0 }}>
            <label>Estado</label>
            <select value=${filtroEstado} onChange=${(e) => setFiltroEstado(e.target.value)}>
              <option value="en_curso">En curso (borrador, enviado, aprobado)</option>
              <option value="vencidos">Vencidos sin respuesta</option>
              <option value="todos">Todos</option>
              ${Object.entries(ESTADOS_PRESUPUESTO).map(([v, info]) => html`<option key=${v} value=${v}>${info.etiqueta}</option>`)}
            </select>
          </div>
        </div>
      </div>

      <div class="card" style=${{ padding: 0 }}>
        ${error && html`<div class="login-error" style=${{ margin: '16px' }}>${error}</div>`}
        ${cargando
          ? html`<div style=${{ padding: '32px', textAlign: 'center' }} class="texto-secundario">Cargando presupuestos…</div>`
          : filtrados.length === 0
          ? html`<div style=${{ padding: '32px', textAlign: 'center' }} class="texto-secundario">No hay presupuestos con estos filtros.</div>`
          : html`<table style=${{ width: '100%', borderCollapse: 'collapse' }}>
              <${CabeceraTablaPresupuestos} />
              <tbody>${filtrados.map((x) => html`<${FilaPresupuesto} key=${x.id} p=${x} onClick=${() => setVista(x.id)} />`)}</tbody>
            </table>`}
        ${!cargando && presupuestos.length >= limite && html`
          <div class="flex items-center justify-between" style=${{ padding: '12px 16px', borderTop: '1px solid var(--color-borde)' }}>
            <span class="texto-secundario">Se cargaron los últimos ${presupuestos.length} presupuestos.</span>
            <button class="btn" onClick=${() => setLimite((l) => l + 300)}>Cargar más</button>
          </div>`}
      </div>
    </div>
  `;
}
