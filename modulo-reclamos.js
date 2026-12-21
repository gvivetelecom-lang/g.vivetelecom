// modulo-reclamos.js — Gestión de reclamos (tickets) con seguimiento
// hasta su cierre. Cada reclamo tiene un número correlativo (REC-000001),
// un historial inmutable de seguimientos (notas, cambios de estado y
// asignaciones) y un plazo de atención según la prioridad.
// Se carga antes de modulo-clientes.js (la ficha del cliente usa
// TarjetaReclamosCliente).

const ESTADOS_RECLAMO = {
  abierto:    { etiqueta: 'Abierto',     clase: 'etiqueta-pendiente' },
  asignado:   { etiqueta: 'Asignado',    clase: 'etiqueta-info' },
  en_proceso: { etiqueta: 'En proceso',  clase: 'etiqueta-proceso' },
  en_espera:  { etiqueta: 'En espera',   clase: 'etiqueta-inactivo' },
  resuelto:   { etiqueta: 'Resuelto',    clase: 'etiqueta-activo' },
  cerrado:    { etiqueta: 'Cerrado',     clase: 'etiqueta-inactivo' },
  cancelado:  { etiqueta: 'Cancelado',   clase: 'etiqueta-inactivo' },
};

const ESTADOS_RECLAMO_ABIERTOS = ['abierto', 'asignado', 'en_proceso', 'en_espera'];

// A qué estados se puede pasar desde cada uno
const TRANSICIONES_RECLAMO = {
  abierto:    ['asignado', 'en_proceso', 'en_espera', 'resuelto', 'cancelado'],
  asignado:   ['en_proceso', 'en_espera', 'resuelto', 'cancelado'],
  en_proceso: ['en_espera', 'resuelto', 'cancelado'],
  en_espera:  ['en_proceso', 'resuelto', 'cancelado'],
  resuelto:   ['cerrado', 'en_proceso'], // cerrar o reabrir
  cerrado:    [],
  cancelado:  [],
};

const PRIORIDADES_RECLAMO = {
  urgente: { etiqueta: 'Urgente', clase: 'etiqueta-suspendido', horas: 4 },
  alta:    { etiqueta: 'Alta',    clase: 'etiqueta-pendiente',  horas: 24 },
  media:   { etiqueta: 'Media',   clase: 'etiqueta-info',       horas: 48 },
  baja:    { etiqueta: 'Baja',    clase: 'etiqueta-inactivo',   horas: 72 },
};

const CATEGORIAS_RECLAMO = {
  sin_internet:    'Sin internet',
  lentitud:        'Lentitud',
  intermitencia:   'Cortes / intermitencia',
  wifi_equipo:     'WiFi / equipo (ONU, router)',
  facturacion:     'Facturación / cobro',
  instalacion:     'Instalación / visita técnica',
  cambio_plan:     'Cambio de plan o domicilio',
  otro:            'Otro',
};

const CANALES_RECLAMO = {
  telefono: 'Teléfono',
  whatsapp: 'WhatsApp',
  presencial: 'Presencial',
  email: 'Correo',
  otro: 'Otro',
};

// Roles que pueden crear y gestionar reclamos (coincide con firestore.rules)
function puedeGestionarReclamos(rol) {
  return ['superadmin', 'admin_red', 'operador', 'comercial', 'soporte_tecnico'].includes(rol);
}

function EtiquetaEstadoReclamo({ estado }) {
  const info = ESTADOS_RECLAMO[estado] ?? { etiqueta: estado, clase: 'etiqueta-info' };
  return html`<span class="etiqueta-estado ${info.clase}">${info.etiqueta}</span>`;
}

function EtiquetaPrioridadReclamo({ prioridad }) {
  const info = PRIORIDADES_RECLAMO[prioridad] ?? { etiqueta: prioridad, clase: 'etiqueta-info' };
  return html`<span class="etiqueta-estado ${info.clase}">${info.etiqueta}</span>`;
}

function fechaDeReclamo(ts) {
  if (!ts) return null;
  return ts.toDate ? ts.toDate() : new Date(ts.seconds * 1000);
}

function fmtFechaHoraReclamo(ts) {
  const d = fechaDeReclamo(ts);
  if (!d) return '—';
  return d.toLocaleString('es-PY', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function reclamoVencido(r) {
  if (!ESTADOS_RECLAMO_ABIERTOS.includes(r.estado)) return false;
  const lim = fechaDeReclamo(r.fechaLimite);
  return !!lim && lim.getTime() < Date.now();
}

// Semáforo del plazo: verde = en plazo, amarillo = queda menos del 25 %
// del tiempo total, rojo = vencido. Sin semáforo si el reclamo ya terminó.
function estadoPlazoReclamo(r) {
  if (!ESTADOS_RECLAMO_ABIERTOS.includes(r.estado)) return null;
  const lim = fechaDeReclamo(r.fechaLimite);
  if (!lim) return null;
  const ahora = Date.now();
  const restante = lim.getTime() - ahora;
  if (restante < 0) return 'rojo';
  const ini = fechaDeReclamo(r.fechaCreacion)?.getTime() ?? ahora;
  const total = Math.max(lim.getTime() - ini, 1);
  return restante / total < 0.25 ? 'amarillo' : 'verde';
}

function textoPlazoReclamo(r) {
  const lim = fechaDeReclamo(r.fechaLimite);
  if (!lim || !ESTADOS_RECLAMO_ABIERTOS.includes(r.estado)) return '';
  const min = Math.round(Math.abs(lim.getTime() - Date.now()) / 60000);
  const dur = min < 60 ? `${min} min` : min < 2880 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} días`;
  return lim.getTime() < Date.now() ? `vencido hace ${dur}` : `vence en ${dur}`;
}

const COLORES_SEMAFORO = { verde: '#198754', amarillo: '#D97706', rojo: '#DC2626' };

function PuntoPlazo({ reclamo, conTexto }) {
  const est = estadoPlazoReclamo(reclamo);
  if (!est) return null;
  return html`
    <span title=${textoPlazoReclamo(reclamo)} style=${{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: est === 'rojo' ? COLORES_SEMAFORO.rojo : 'inherit', fontWeight: est === 'rojo' ? 600 : 400 }}>
      <span style=${{ width: '10px', height: '10px', borderRadius: '50%', background: COLORES_SEMAFORO[est], display: 'inline-block' }}></span>
      ${conTexto && textoPlazoReclamo(reclamo)}
    </span>`;
}

const marcaTiempoServidor = () => firebase.firestore.FieldValue.serverTimestamp();

// ---------------------------------------------------------------------
// Operaciones (todas atómicas: el reclamo y su seguimiento se escriben
// juntos, así el historial nunca queda desfasado)
// ---------------------------------------------------------------------

function usuarioActualReclamos() {
  const u = auth.currentUser;
  return { uid: u?.uid ?? null, email: u?.email ?? null };
}

async function crearReclamo({ clienteId, servicioId, categoria, prioridad, canal, asunto, descripcion }) {
  const { uid, email } = usuarioActualReclamos();
  const contadorRef = db.collection('contadores').doc('reclamos');
  const reclamoRef = db.collection('reclamos').doc();
  const seguimientoRef = reclamoRef.collection('seguimientos').doc();
  const horas = PRIORIDADES_RECLAMO[prioridad]?.horas ?? 48;
  const fechaLimite = firebase.firestore.Timestamp.fromDate(new Date(Date.now() + horas * 3600 * 1000));

  const numero = await db.runTransaction(async (tx) => {
    const snap = await tx.get(contadorRef);
    const ultimo = snap.exists ? (snap.data().ultimo ?? 0) : 0;
    const nuevo = ultimo + 1;
    tx.set(contadorRef, { ultimo: nuevo });

    const numeroTexto = `REC-${String(nuevo).padStart(6, '0')}`;
    tx.set(reclamoRef, {
      numero: numeroTexto,
      clienteId,
      servicioId: servicioId || null,
      categoria,
      prioridad,
      canal,
      asunto,
      descripcion,
      estado: 'abierto',
      asignadoA: null,
      asignadoTecnicoId: null,
      asignadoEmail: null,
      asignadoUid: null,
      solucion: null,
      fechaCreacion: marcaTiempoServidor(),
      fechaLimite,
      fechaResolucion: null,
      fechaCierre: null,
      creadoPor: uid,
      creadoPorEmail: email,
      ultimaModificacion: { usuarioId: uid, fecha: marcaTiempoServidor() },
    });
    tx.set(seguimientoRef, {
      tipo: 'creacion',
      texto: 'Reclamo creado.',
      estadoAnterior: null,
      estadoNuevo: 'abierto',
      usuarioId: uid,
      usuarioEmail: email,
      fecha: marcaTiempoServidor(),
    });
    return numeroTexto;
  });
  return numero;
}

async function agregarSeguimientoReclamo(reclamoId, { tipo, texto, estadoAnterior = null, estadoNuevo = null }, cambiosReclamo = null) {
  const { uid, email } = usuarioActualReclamos();
  const reclamoRef = db.collection('reclamos').doc(reclamoId);
  const batch = db.batch();
  if (cambiosReclamo) {
    batch.update(reclamoRef, {
      ...cambiosReclamo,
      ultimaModificacion: { usuarioId: uid, fecha: marcaTiempoServidor() },
    });
  }
  batch.set(reclamoRef.collection('seguimientos').doc(), {
    tipo, texto, estadoAnterior, estadoNuevo,
    usuarioId: uid, usuarioEmail: email,
    fecha: marcaTiempoServidor(),
  });
  await batch.commit();
}

// ---------------------------------------------------------------------
// Datos
// ---------------------------------------------------------------------

// Lista liviana de clientes para el buscador del formulario de alta
function useClientesParaReclamo() {
  const [clientes, setClientes] = useState([]);
  useEffect(() => {
    const unsub = db.collection('clientes').orderBy('nombre').onSnapshot(
      (snap) => setClientes(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (err) => console.error(err)
    );
    return unsub;
  }, []);
  return clientes;
}

function useTecnicos() {
  const [tecnicos, setTecnicos] = useState([]);
  useEffect(() => {
    const unsub = db.collection('tecnicos').orderBy('nombre').onSnapshot(
      (snap) => setTecnicos(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (err) => console.error(err)
    );
    return unsub;
  }, []);
  return tecnicos;
}

// id de cliente → razón social (para la columna "Razón social" y la búsqueda)
function useRazonesSocialesGlobal() {
  const [mapa, setMapa] = useState({});
  useEffect(() => {
    const unsub = db.collection('clientes').onSnapshot(
      (snap) => {
        const m = {};
        snap.docs.forEach((d) => { m[d.id] = d.data().razonSocial ?? null; });
        setMapa(m);
      },
      (err) => console.error(err)
    );
    return unsub;
  }, []);
  return mapa;
}

function emailActualReclamos() {
  return (auth.currentUser?.email ?? '').toLowerCase();
}

function useReclamosCliente(clienteId) {
  const [reclamos, setReclamos] = useState([]);
  useEffect(() => {
    const unsub = db.collection('reclamos').where('clienteId', '==', clienteId).onSnapshot(
      (snap) => {
        const filas = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        filas.sort((a, b) => (fechaDeReclamo(b.fechaCreacion)?.getTime() ?? 0) - (fechaDeReclamo(a.fechaCreacion)?.getTime() ?? 0));
        setReclamos(filas);
      },
      (err) => console.error(err)
    );
    return unsub;
  }, [clienteId]);
  return reclamos;
}

function useReclamosGlobal(limite, desde) {
  const [reclamos, setReclamos] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);
  useEffect(() => {
    setError(null);
    // Con "desde" se consulta el rango en el servidor (mismo campo que el orden: no requiere índice)
    let consulta = db.collection('reclamos');
    if (desde) consulta = consulta.where('fechaCreacion', '>=', firebase.firestore.Timestamp.fromDate(new Date(desde + 'T00:00:00')));
    const unsub = consulta.orderBy('fechaCreacion', 'desc').limit(limite).onSnapshot(
      (snap) => {
        setReclamos(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        setCargando(false);
      },
      (err) => {
        setError(err.code === 'permission-denied'
          ? 'Sin permiso para leer reclamos. ¿Se desplegaron las reglas de Firestore de la v1.46?'
          : 'No fue posible cargar los reclamos.');
        setCargando(false);
        console.error(err);
      }
    );
    return unsub;
  }, [limite, desde]);
  return { reclamos, cargando, error };
}

// ---------------------------------------------------------------------
// Alta de reclamo
// ---------------------------------------------------------------------

function FormularioReclamo({ clienteIdFijo, onCancelar, onCompletado }) {
  const clientes = useClientesParaReclamo();
  const [clienteId, setClienteId] = useState(clienteIdFijo ?? '');
  const [busquedaCliente, setBusquedaCliente] = useState('');
  const [servicios, setServicios] = useState([]);
  const [servicioId, setServicioId] = useState('');
  const [categoria, setCategoria] = useState('sin_internet');
  const [prioridad, setPrioridad] = useState('media');
  const [canal, setCanal] = useState('telefono');
  const [asunto, setAsunto] = useState('');
  const [descripcion, setDescripcion] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    setServicioId('');
    if (!clienteId) { setServicios([]); return undefined; }
    const unsub = db.collection('servicios').where('clienteId', '==', clienteId).onSnapshot(
      (snap) => setServicios(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (err) => console.error(err)
    );
    return unsub;
  }, [clienteId]);

  const clienteElegido = clientes.find((c) => c.id === clienteId);

  const coincidencias = useMemo(() => {
    const q = busquedaCliente.trim().toLowerCase();
    if (!q) return [];
    return clientes
      .filter((c) => [c.nombre, c.razonSocial, c.nombreFantasia, c.codigo, c.documento, c.ruc]
        .some((v) => v && String(v).toLowerCase().includes(q)))
      .slice(0, 8);
  }, [clientes, busquedaCliente]);

  const confirmar = async (e) => {
    e.preventDefault();
    if (!clienteId) { setError('Elegí el cliente del reclamo.'); return; }
    if (!asunto.trim()) { setError('El asunto es obligatorio.'); return; }
    setEnviando(true);
    setError(null);
    try {
      const numero = await crearReclamo({
        clienteId, servicioId, categoria, prioridad, canal,
        asunto: asunto.trim(), descripcion: descripcion.trim(),
      });
      onCompletado(numero);
    } catch (err) {
      setError(err.code === 'permission-denied'
        ? 'Sin permiso para crear reclamos (o faltan desplegar las reglas de Firestore).'
        : 'No fue posible crear el reclamo.');
      console.error(err);
      setEnviando(false);
    }
  };

  return html`
    <div class="card" style=${{ maxWidth: '640px', marginBottom: '16px' }}>
      <div class="card-titulo">Nuevo reclamo</div>
      ${error && html`<div class="login-error">${error}</div>`}

      <form onSubmit=${confirmar}>
        ${!clienteIdFijo && html`
          <div class="campo">
            <label>Cliente</label>
            ${clienteElegido
              ? html`
                  <div class="flex items-center justify-between">
                    <span><strong>${clienteElegido.nombre}</strong> <span class="mono texto-secundario">${clienteElegido.codigo}</span></span>
                    <button type="button" class="btn btn-secundario" style=${{ padding: '4px 10px' }} onClick=${() => { setClienteId(''); setBusquedaCliente(''); }}>Cambiar</button>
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

        ${clienteId && servicios.length > 0 && html`
          <div class="campo">
            <label>Servicio afectado (opcional)</label>
            <select value=${servicioId} onChange=${(e) => setServicioId(e.target.value)}>
              <option value="">— General / no aplica —</option>
              ${servicios.map((s) => html`<option key=${s.id} value=${s.id}>${s.usuarioPPPoE ?? s.tipoConexion ?? s.id}${s.ipAsignadaId ? ` · ${s.ipAsignadaId}` : ''}</option>`)}
            </select>
          </div>`}

        <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
          <div class="campo" style=${{ flex: '1 1 200px' }}>
            <label>Categoría</label>
            <select value=${categoria} onChange=${(e) => setCategoria(e.target.value)}>
              ${Object.entries(CATEGORIAS_RECLAMO).map(([v, t]) => html`<option key=${v} value=${v}>${t}</option>`)}
            </select>
          </div>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Prioridad</label>
            <select value=${prioridad} onChange=${(e) => setPrioridad(e.target.value)}>
              ${Object.entries(PRIORIDADES_RECLAMO).map(([v, info]) => html`<option key=${v} value=${v}>${info.etiqueta} (atender en ${info.horas} h)</option>`)}
            </select>
          </div>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Canal de contacto</label>
            <select value=${canal} onChange=${(e) => setCanal(e.target.value)}>
              ${Object.entries(CANALES_RECLAMO).map(([v, t]) => html`<option key=${v} value=${v}>${t}</option>`)}
            </select>
          </div>
        </div>

        <div class="campo">
          <label>Asunto</label>
          <input type="text" value=${asunto} onInput=${(e) => setAsunto(e.target.value)} placeholder="ej: Sin internet desde ayer a la noche" />
        </div>
        <div class="campo">
          <label>Descripción (opcional)</label>
          <textarea value=${descripcion} onInput=${(e) => setDescripcion(e.target.value)} rows="3"></textarea>
        </div>

        <div class="flex justify-between">
          <button type="button" class="btn btn-secundario" onClick=${onCancelar} disabled=${enviando}>Cancelar</button>
          <button type="submit" class="btn btn-principal" disabled=${enviando}>${enviando ? 'Creando…' : 'Crear reclamo'}</button>
        </div>
      </form>
    </div>
  `;
}

// ---------------------------------------------------------------------
// Lista de técnicos (la administran superadmin y admin_red)
// ---------------------------------------------------------------------

function puedeAdministrarTecnicos(rol) {
  return rol === 'superadmin' || rol === 'admin_red';
}

function PanelTecnicos({ onCerrar }) {
  const tecnicos = useTecnicos();
  const [nombre, setNombre] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState(null);
  const [trabajando, setTrabajando] = useState(false);

  const agregar = async (e) => {
    e.preventDefault();
    const n = nombre.trim().toUpperCase();
    if (!n) { setError('El nombre es obligatorio.'); return; }
    if (tecnicos.some((t) => t.nombre === n)) { setError('Ya existe un técnico con ese nombre.'); return; }
    setTrabajando(true); setError(null);
    try {
      await db.collection('tecnicos').add({
        nombre: n,
        email: email.trim().toLowerCase() || null,
        activo: true,
        fechaAlta: marcaTiempoServidor(),
      });
      setNombre(''); setEmail('');
    } catch (err) {
      setError(err.code === 'permission-denied' ? 'Sin permiso para administrar técnicos.' : 'No fue posible guardar.');
      console.error(err);
    } finally { setTrabajando(false); }
  };

  const alternar = async (t) => {
    setError(null);
    try { await db.collection('tecnicos').doc(t.id).update({ activo: !t.activo }); }
    catch (err) { setError('No fue posible actualizar el técnico.'); console.error(err); }
  };

  return html`
    <div class="card" style=${{ maxWidth: '640px', marginBottom: '16px' }}>
      <div class="flex items-center justify-between" style=${{ marginBottom: '12px' }}>
        <div class="card-titulo" style=${{ margin: 0 }}>Técnicos (${tecnicos.filter((t) => t.activo).length} activos)</div>
        <button class="btn btn-secundario" onClick=${onCerrar}>Cerrar</button>
      </div>
      ${error && html`<div class="login-error">${error}</div>`}
      <form onSubmit=${agregar} class="flex gap-16" style=${{ flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '12px' }}>
        <div class="campo" style=${{ flex: '1 1 200px', marginBottom: 0 }}>
          <label>Nombre</label>
          <input type="text" value=${nombre} onInput=${(e) => setNombre(e.target.value)} placeholder="ej: JUAN PÉREZ" />
        </div>
        <div class="campo" style=${{ flex: '1 1 200px', marginBottom: 0 }}>
          <label>Correo de su usuario (opcional)</label>
          <input type="text" value=${email} onInput=${(e) => setEmail(e.target.value)} placeholder="para el filtro 'Asignados a mí'" />
        </div>
        <button type="submit" class="btn btn-principal" disabled=${trabajando}>Agregar</button>
      </form>
      ${tecnicos.length === 0
        ? html`<p class="texto-secundario">Todavía no hay técnicos cargados. Agregá al menos uno para poder asignar reclamos.</p>`
        : tecnicos.map((t) => html`
            <div key=${t.id} class="flex items-center justify-between" style=${{ padding: '8px 0', borderTop: '1px solid var(--color-borde)' }}>
              <div>
                <span style=${{ fontWeight: 500, opacity: t.activo ? 1 : 0.5 }}>${t.nombre}</span>
                ${t.email && html`<span class="texto-secundario"> · ${t.email}</span>`}
                ${!t.activo && html`<span class="etiqueta-estado etiqueta-inactivo" style=${{ marginLeft: '6px' }}>Inactivo</span>`}
              </div>
              <button class="btn btn-secundario" style=${{ padding: '4px 10px' }} onClick=${() => alternar(t)}>${t.activo ? 'Desactivar' : 'Activar'}</button>
            </div>`)}
    </div>
  `;
}

// ---------------------------------------------------------------------
// Orden de atención imprimible (para entregar al técnico)
// ---------------------------------------------------------------------

function escHtmlReclamo(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function imprimirReclamo(reclamo) {
  // La ventana se abre YA (dentro del clic) para que el navegador no la
  // bloquee; después se completa con los datos.
  const win = window.open('', '_blank');
  if (!win) throw new Error('ventana-bloqueada');
  win.document.write('<p style="font-family:sans-serif;padding:24px">Preparando orden de atención…</p>');

  try {
    const [cliDoc, segSnap, planesSnap] = await Promise.all([
      db.collection('clientes').doc(reclamo.clienteId).get(),
      db.collection('reclamos').doc(reclamo.id).collection('seguimientos').orderBy('fecha', 'asc').get(),
      db.collection('planes').get(),
    ]);
    const cli = cliDoc.exists ? cliDoc.data() : {};
    const planes = {};
    planesSnap.docs.forEach((d) => { planes[d.id] = d.data().nombre; });

    // Servicio afectado; si el reclamo es general, todos los del cliente
    let servicios = [];
    if (reclamo.servicioId) {
      const sd = await db.collection('servicios').doc(reclamo.servicioId).get();
      if (sd.exists) servicios = [{ id: sd.id, ...sd.data() }];
    } else {
      const ss = await db.collection('servicios').where('clienteId', '==', reclamo.clienteId).get();
      servicios = ss.docs.map((d) => ({ id: d.id, ...d.data() }));
    }

    const notas = segSnap.docs.map((d) => d.data()).filter((x) => x.tipo === 'nota').slice(-5);
    const e = escHtmlReclamo;
    const logo = new URL('logo-vive.png', window.location.href).href;
    const linea = (n) => Array.from({ length: n }, () => '<div class="linea"></div>').join('');
    const dato = (t, v) => `<div class="dato"><span>${e(t)}</span><strong>${e(v || '—')}</strong></div>`;
    const prio = PRIORIDADES_RECLAMO[reclamo.prioridad]?.etiqueta ?? reclamo.prioridad;

    const filasServicios = servicios.length === 0
      ? '<tr><td colspan="5">El cliente no tiene servicios cargados.</td></tr>'
      : servicios.map((sv) => `<tr>
          <td>${e((sv.tipoConexion ?? '').toUpperCase())}</td>
          <td>${e(planes[sv.planId] ?? sv.planId)}</td>
          <td class="mono">${e(sv.usuarioPPPoE)}</td>
          <td class="mono">${e(sv.ipAsignadaId)}</td>
          <td class="mono">${e(sv.onuSerial)}</td></tr>`).join('');

    const docHtml = `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8" />
<title>Orden de atención ${e(reclamo.numero)}</title>
<style>
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: 11pt; color: #111; margin: 0; }
  .mono { font-family: 'Courier New', monospace; font-size: 10pt; }
  header { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #F26B1D; padding-bottom: 8px; margin-bottom: 12px; }
  header img { height: 46px; }
  header .titulo { text-align: right; }
  header .titulo h1 { margin: 0; font-size: 16pt; }
  header .titulo .num { font-size: 14pt; font-weight: bold; color: #F26B1D; }
  h2 { font-size: 10.5pt; text-transform: uppercase; letter-spacing: .04em; background: #f3f3f3; padding: 4px 8px; margin: 14px 0 8px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 16px; }
  .dato span { display: block; font-size: 8.5pt; color: #666; text-transform: uppercase; }
  .dato strong { font-size: 11pt; }
  .full { grid-column: 1 / -1; }
  table { width: 100%; border-collapse: collapse; font-size: 10pt; }
  th, td { border: 1px solid #bbb; padding: 4px 6px; text-align: left; }
  th { background: #f8f8f8; font-size: 8.5pt; text-transform: uppercase; }
  .asunto { font-size: 12pt; font-weight: bold; margin-bottom: 4px; }
  .desc { white-space: pre-wrap; margin: 0; }
  .linea { border-bottom: 1px solid #888; height: 22px; }
  .checks span { display: inline-block; margin-right: 18px; }
  .firmas { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-top: 36px; }
  .firma { border-top: 1px solid #111; padding-top: 4px; text-align: center; font-size: 9.5pt; }
  .pie { margin-top: 14px; font-size: 8pt; color: #777; text-align: center; }
  section { page-break-inside: avoid; }
</style></head>
<body>
<header>
  <img src="${e(logo)}" alt="Vive" />
  <div class="titulo"><h1>Orden de atención</h1><div class="num">${e(reclamo.numero)}</div></div>
</header>

<section>
  <h2>Reclamo</h2>
  <div class="grid">
    ${dato('Prioridad', prio)}
    ${dato('Categoría', CATEGORIAS_RECLAMO[reclamo.categoria] ?? reclamo.categoria)}
    ${dato('Fecha del reclamo', fmtFechaHoraReclamo(reclamo.fechaCreacion))}
    ${dato('Plazo de atención', fmtFechaHoraReclamo(reclamo.fechaLimite))}
    ${dato('Canal de contacto', CANALES_RECLAMO[reclamo.canal] ?? reclamo.canal)}
    ${dato('Técnico asignado', reclamo.asignadoA ?? 'Sin asignar')}
  </div>
  <div style="margin-top:8px">
    <div class="asunto">${e(reclamo.asunto)}</div>
    ${reclamo.descripcion ? `<p class="desc">${e(reclamo.descripcion)}</p>` : ''}
  </div>
</section>

<section>
  <h2>Cliente</h2>
  <div class="grid">
    ${dato('Nombre', cli.nombre)}
    ${dato('Código', cli.codigo)}
    ${cli.razonSocial ? dato('Razón social', cli.razonSocial) : ''}
    ${dato('Documento / RUC', cli.documento || cli.ruc)}
    ${dato('Teléfono', cli.telefono)}
    ${dato('Ciudad / Zona', [cli.ciudad, cli.zona].filter(Boolean).join(' / '))}
    <div class="dato full"><span>Dirección</span><strong>${e(cli.direccion || '—')}</strong></div>
  </div>
</section>

<section>
  <h2>${reclamo.servicioId ? 'Servicio afectado' : 'Servicios del cliente'}</h2>
  <table>
    <thead><tr><th>Tipo</th><th>Plan</th><th>Usuario PPPoE</th><th>IP</th><th>S/N ONU</th></tr></thead>
    <tbody>${filasServicios}</tbody>
  </table>
</section>

${notas.length > 0 ? `<section><h2>Notas previas</h2>${notas.map((n) => `<p class="desc" style="margin:0 0 4px">• ${e(n.texto)} <span style="color:#777;font-size:8.5pt">(${e(fmtFechaHoraReclamo(n.fecha))})</span></p>`).join('')}</section>` : ''}

<section>
  <h2>Atención (completa el técnico)</h2>
  <div class="grid" style="margin-bottom:6px">
    <div class="dato"><span>Fecha de visita</span><strong>____ / ____ / ________</strong></div>
    <div class="dato"><span>Hora llegada / salida</span><strong>______ : ______ &nbsp;/&nbsp; ______ : ______</strong></div>
  </div>
  <div class="dato"><span>Diagnóstico / trabajo realizado</span></div>
  ${linea(5)}
  <div class="dato" style="margin-top:8px"><span>Materiales / equipos utilizados</span></div>
  ${linea(2)}
  <p class="checks" style="margin:12px 0 0"><strong>¿Quedó resuelto?</strong> &nbsp; <span>☐ Sí</span><span>☐ No — requiere nueva visita</span><span>☐ Derivar a otra área</span></p>
</section>

<div class="firmas">
  <div class="firma">Firma del técnico${reclamo.asignadoA ? ` — ${e(reclamo.asignadoA)}` : ''}</div>
  <div class="firma">Firma y aclaración del cliente (conformidad)</div>
</div>

<div class="pie">Vive Telecom S.A. · Orden impresa el ${e(new Date().toLocaleString('es-PY'))}</div>
<script>window.addEventListener('load', function () { setTimeout(function () { window.print(); }, 300); });<\/script>
</body></html>`;

    win.document.open();
    win.document.write(docHtml);
    win.document.close();
  } catch (err) {
    win.close();
    throw err;
  }
}

// ---------------------------------------------------------------------
// Detalle del reclamo: datos, acciones y línea de tiempo
// ---------------------------------------------------------------------

function useSeguimientosReclamo(reclamoId) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const unsub = db.collection('reclamos').doc(reclamoId).collection('seguimientos').orderBy('fecha', 'asc').onSnapshot(
      (snap) => setItems(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (err) => console.error(err)
    );
    return unsub;
  }, [reclamoId]);
  return items;
}

const ICONO_SEGUIMIENTO = {
  creacion: 'fa-circle-plus',
  nota: 'fa-comment',
  estado: 'fa-arrows-rotate',
  asignacion: 'fa-user-check',
  plazo: 'fa-calendar-day',
  edicion: 'fa-pen',
  cobro: 'fa-money-bill-wave',
};

function DetalleReclamo({ reclamoId, rol, volver, navegarACliente }) {
  const [reclamo, setReclamo] = useState(undefined);
  const [nombreCliente, setNombreCliente] = useState(null);
  const [razonSocialCliente, setRazonSocialCliente] = useState(null);
  const seguimientos = useSeguimientosReclamo(reclamoId);
  const tecnicos = useTecnicos();
  const puedeGestionar = puedeGestionarReclamos(rol);

  const [nota, setNota] = useState('');
  const [nuevoEstado, setNuevoEstado] = useState('');
  const [textoEstado, setTextoEstado] = useState('');
  const [tecnicoElegido, setTecnicoElegido] = useState('');
  const [nuevoPlazo, setNuevoPlazo] = useState('');
  const [motivoPlazo, setMotivoPlazo] = useState('');
  const [editando, setEditando] = useState(false);
  const [asuntoEdit, setAsuntoEdit] = useState('');
  const [descripcionEdit, setDescripcionEdit] = useState('');
  const [trabajando, setTrabajando] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    const unsub = db.collection('reclamos').doc(reclamoId).onSnapshot(
      (doc) => setReclamo(doc.exists ? { id: doc.id, ...doc.data() } : null),
      (err) => { console.error(err); setReclamo(null); }
    );
    return unsub;
  }, [reclamoId]);

  useEffect(() => {
    if (!reclamo?.clienteId) return;
    db.collection('clientes').doc(reclamo.clienteId).get()
      .then((d) => {
        setNombreCliente(d.exists ? d.data().nombre : null);
        setRazonSocialCliente(d.exists ? (d.data().razonSocial ?? null) : null);
      })
      .catch(() => {});
  }, [reclamo?.clienteId]);

  const ejecutar = async (fn) => {
    setTrabajando(true);
    setError(null);
    try { await fn(); }
    catch (err) {
      setError(err.code === 'permission-denied' ? 'Sin permiso para esta acción.' : 'No fue posible guardar el cambio.');
      console.error(err);
    } finally { setTrabajando(false); }
  };

  if (reclamo === undefined) return html`<div class="texto-secundario">Cargando reclamo…</div>`;
  if (reclamo === null) {
    return html`<div><button class="btn btn-secundario" onClick=${volver}>← Volver</button><p class="texto-secundario" style=${{ marginTop: '16px' }}>El reclamo no existe o no tenés permiso para verlo.</p></div>`;
  }

  const imprimir = () => ejecutar(async () => {
    try { await imprimirReclamo(reclamo); }
    catch (err) {
      if (err.message === 'ventana-bloqueada') {
        setError('El navegador bloqueó la ventana de impresión. Permití las ventanas emergentes para este sitio y probá de nuevo.');
      } else { throw err; }
    }
  });

  // Asunto y descripción solo se editan mientras el reclamo sigue abierto
  // (no resuelto, cerrado ni cancelado).
  const editable = puedeGestionar && ESTADOS_RECLAMO_ABIERTOS.includes(reclamo.estado);

  const empezarEdicion = () => {
    setAsuntoEdit(reclamo.asunto ?? '');
    setDescripcionEdit(reclamo.descripcion ?? '');
    setError(null);
    setEditando(true);
  };

  const guardarEdicion = () => ejecutar(async () => {
    const asunto = asuntoEdit.trim();
    const descripcion = descripcionEdit.trim();
    if (!asunto) { setError('El asunto no puede quedar vacío.'); return; }
    const cambioAsunto = asunto !== (reclamo.asunto ?? '');
    const cambioDescripcion = descripcion !== (reclamo.descripcion ?? '');
    if (!cambioAsunto && !cambioDescripcion) { setEditando(false); return; }

    const partes = [];
    if (cambioAsunto) partes.push(`Asunto cambiado de «${reclamo.asunto}» a «${asunto}».`);
    if (cambioDescripcion) partes.push(reclamo.descripcion ? 'Descripción modificada.' : 'Descripción agregada.');
    await agregarSeguimientoReclamo(
      reclamo.id,
      { tipo: 'edicion', texto: partes.join(' ') },
      { asunto, descripcion }
    );
    setEditando(false);
  });

  const agregarNota = () => ejecutar(async () => {
    if (!nota.trim()) return;
    await agregarSeguimientoReclamo(reclamo.id, { tipo: 'nota', texto: nota.trim() });
    setNota('');
  });

  const asignarA = (t) => ejecutar(async () => {
    if (!t) return;
    const cambios = { asignadoA: t.nombre, asignadoTecnicoId: t.id, asignadoEmail: t.email ?? null, asignadoUid: null };
    if (reclamo.estado === 'abierto') cambios.estado = 'asignado';
    const texto = reclamo.asignadoA && reclamo.asignadoA !== t.nombre
      ? `Reasignado de ${reclamo.asignadoA} a ${t.nombre}.`
      : `Asignado a ${t.nombre}.`;
    await agregarSeguimientoReclamo(
      reclamo.id,
      { tipo: 'asignacion', texto, estadoAnterior: reclamo.estado, estadoNuevo: cambios.estado ?? reclamo.estado },
      cambios
    );
    setTecnicoElegido('');
  });

  const tecnicosActivos = tecnicos.filter((t) => t.activo);
  const miTecnico = tecnicosActivos.find((t) => t.email && t.email === emailActualReclamos());

  const reprogramarPlazo = () => ejecutar(async () => {
    const fecha = nuevoPlazo ? new Date(nuevoPlazo) : null;
    if (!fecha || isNaN(fecha.getTime())) { setError('Elegí la nueva fecha y hora del plazo.'); return; }
    if (fecha.getTime() <= Date.now()) { setError('El nuevo plazo tiene que ser una fecha futura.'); return; }
    if (!motivoPlazo.trim()) { setError('Indicá el motivo de la reprogramación.'); return; }
    await agregarSeguimientoReclamo(
      reclamo.id,
      { tipo: 'plazo', texto: `Plazo reprogramado de ${fmtFechaHoraReclamo(reclamo.fechaLimite)} a ${fmtFechaHoraReclamo(firebase.firestore.Timestamp.fromDate(fecha))}. Motivo: ${motivoPlazo.trim()}` },
      { fechaLimite: firebase.firestore.Timestamp.fromDate(fecha) }
    );
    setNuevoPlazo('');
    setMotivoPlazo('');
  });

  const cambiarEstado = () => ejecutar(async () => {
    if (!nuevoEstado) return;
    const texto = textoEstado.trim();
    if (nuevoEstado === 'resuelto' && !texto) { setError('Para marcar como resuelto, describí la solución aplicada.'); return; }
    if (nuevoEstado === 'cancelado' && !texto) { setError('Para cancelar, indicá el motivo.'); return; }

    const cambios = { estado: nuevoEstado };
    if (nuevoEstado === 'resuelto') { cambios.solucion = texto; cambios.fechaResolucion = marcaTiempoServidor(); }
    if (nuevoEstado === 'cerrado') { cambios.fechaCierre = marcaTiempoServidor(); }
    if (reclamo.estado === 'resuelto' && nuevoEstado === 'en_proceso') {
      cambios.fechaResolucion = null; cambios.solucion = null; // reabierto
    }
    const etiquetaNueva = ESTADOS_RECLAMO[nuevoEstado].etiqueta;
    const base = reclamo.estado === 'resuelto' && nuevoEstado === 'en_proceso'
      ? 'Reclamo reabierto.' : `Estado cambiado a ${etiquetaNueva}.`;
    await agregarSeguimientoReclamo(
      reclamo.id,
      { tipo: 'estado', texto: texto ? `${base} ${texto}` : base, estadoAnterior: reclamo.estado, estadoNuevo: nuevoEstado },
      cambios
    );
    setNuevoEstado('');
    setTextoEstado('');
  });

  const siguientes = TRANSICIONES_RECLAMO[reclamo.estado] ?? [];
  const finalizado = !ESTADOS_RECLAMO_ABIERTOS.includes(reclamo.estado) && reclamo.estado !== 'resuelto';
  const vencido = reclamoVencido(reclamo);

  return html`
    <div>
      <div class="flex items-center justify-between gap-16" style=${{ marginBottom: '16px', flexWrap: 'wrap' }}>
        <button class="btn btn-secundario" onClick=${volver}><i class="fa-solid fa-arrow-left"></i> Volver</button>
        <div class="flex items-center gap-8">
          ${editable && !editando && html`
            <button class="btn btn-secundario" onClick=${empezarEdicion} disabled=${trabajando}>
              <i class="fa-solid fa-pen"></i> Editar
            </button>`}
          <button class="btn btn-secundario" onClick=${imprimir} disabled=${trabajando}>
            <i class="fa-solid fa-print"></i> Imprimir orden
          </button>
          <${EtiquetaPrioridadReclamo} prioridad=${reclamo.prioridad} />
          <${EtiquetaEstadoReclamo} estado=${reclamo.estado} />
        </div>
      </div>

      <div class="card" style=${{ marginBottom: '16px' }}>
        <div class="mono texto-secundario">${reclamo.numero}</div>
        ${editando && editable
          ? html`
              <div style=${{ margin: '8px 0 16px' }}>
                <div class="campo">
                  <label>Asunto</label>
                  <input type="text" value=${asuntoEdit} onInput=${(e) => setAsuntoEdit(e.target.value)} />
                </div>
                <div class="campo">
                  <label>Descripción</label>
                  <textarea rows="4" value=${descripcionEdit} onInput=${(e) => setDescripcionEdit(e.target.value)} style=${{ width: '100%' }}></textarea>
                </div>
                <div class="flex gap-8">
                  <button class="btn btn-principal" onClick=${guardarEdicion} disabled=${trabajando}>${trabajando ? 'Guardando…' : 'Guardar cambios'}</button>
                  <button class="btn btn-secundario" onClick=${() => { setEditando(false); setError(null); }} disabled=${trabajando}>Cancelar</button>
                </div>
              </div>`
          : html`
              <h1 style=${{ fontSize: 'var(--texto-titulo-principal)', margin: '4px 0 12px' }}>${reclamo.asunto}</h1>
              ${reclamo.descripcion && html`<p style=${{ whiteSpace: 'pre-wrap', marginTop: 0 }}>${reclamo.descripcion}</p>`}`}

        <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
          <div style=${{ flex: '1 1 200px' }}>
            <div class="texto-secundario">Cliente</div>
            <div style=${{ cursor: navegarACliente ? 'pointer' : 'default', fontWeight: 500 }} onClick=${() => navegarACliente && navegarACliente(reclamo.clienteId)}>
              ${nombreCliente ?? reclamo.clienteId} ${navegarACliente && html`<i class="fa-solid fa-arrow-up-right-from-square texto-secundario"></i>`}
            </div>
            ${razonSocialCliente && html`<div class="texto-secundario">Razón social: ${razonSocialCliente}</div>`}
          </div>
          <div style=${{ flex: '1 1 160px' }}>
            <div class="texto-secundario">Categoría</div>
            <div>${CATEGORIAS_RECLAMO[reclamo.categoria] ?? reclamo.categoria}</div>
          </div>
          <div style=${{ flex: '1 1 140px' }}>
            <div class="texto-secundario">Canal</div>
            <div>${CANALES_RECLAMO[reclamo.canal] ?? reclamo.canal}</div>
          </div>
          <div style=${{ flex: '1 1 200px' }}>
            <div class="texto-secundario">Asignado a</div>
            <div>${reclamo.asignadoA ?? 'Sin asignar'}</div>
          </div>
        </div>
        <div class="flex gap-16" style=${{ flexWrap: 'wrap', marginTop: '12px' }}>
          <div style=${{ flex: '1 1 200px' }}>
            <div class="texto-secundario">Creado</div>
            <div>${fmtFechaHoraReclamo(reclamo.fechaCreacion)} <span class="texto-secundario">${reclamo.creadoPorEmail ? `por ${reclamo.creadoPorEmail}` : ''}</span></div>
          </div>
          <div style=${{ flex: '1 1 160px' }}>
            <div class="texto-secundario">Plazo de atención</div>
            <div>
              <${PuntoPlazo} reclamo=${reclamo} /> ${fmtFechaHoraReclamo(reclamo.fechaLimite)}
              ${vencido || estadoPlazoReclamo(reclamo) ? html`<div class="texto-secundario">${textoPlazoReclamo(reclamo)}</div>` : ''}
            </div>
          </div>
          ${reclamo.fechaResolucion && html`
            <div style=${{ flex: '1 1 160px' }}>
              <div class="texto-secundario">Resuelto</div>
              <div>${fmtFechaHoraReclamo(reclamo.fechaResolucion)}</div>
            </div>`}
          ${reclamo.fechaCierre && html`
            <div style=${{ flex: '1 1 160px' }}>
              <div class="texto-secundario">Cerrado</div>
              <div>${fmtFechaHoraReclamo(reclamo.fechaCierre)}</div>
            </div>`}
        </div>
        ${reclamo.solucion && html`
          <div style=${{ marginTop: '12px', padding: '10px 12px', background: 'rgba(25,135,84,0.08)', borderRadius: '6px' }}>
            <div class="texto-secundario">Solución aplicada</div>
            <div style=${{ whiteSpace: 'pre-wrap' }}>${reclamo.solucion}</div>
          </div>`}
      </div>

      ${error && html`<div class="login-error">${error}</div>`}

      ${puedeGestionarCobros(rol) && reclamo.estado !== 'cancelado' && html`<${PanelCobroReclamo} key=${reclamo.id} reclamo=${reclamo} />`}

      ${puedeGestionar && !finalizado && html`
        <div class="card" style=${{ marginBottom: '16px' }}>
          <div class="card-titulo">Acciones</div>

          ${ESTADOS_RECLAMO_ABIERTOS.includes(reclamo.estado) && html`
            <div class="flex gap-16" style=${{ flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '16px' }}>
              <div class="campo" style=${{ flex: '1 1 220px', marginBottom: 0 }}>
                <label>${reclamo.asignadoA ? 'Reasignar a otro técnico' : 'Asignar a'}</label>
                <select value=${tecnicoElegido} onChange=${(e) => setTecnicoElegido(e.target.value)}>
                  <option value="">${tecnicosActivos.length === 0 ? '— No hay técnicos cargados —' : '— Elegir técnico —'}</option>
                  ${tecnicosActivos.map((t) => html`<option key=${t.id} value=${t.id}>${t.nombre}</option>`)}
                </select>
              </div>
              <button class="btn btn-secundario" onClick=${() => asignarA(tecnicosActivos.find((t) => t.id === tecnicoElegido))} disabled=${trabajando || !tecnicoElegido}>${reclamo.asignadoA ? 'Reasignar' : 'Asignar'}</button>
              ${miTecnico && miTecnico.nombre !== reclamo.asignadoA && html`<button class="btn btn-secundario" onClick=${() => asignarA(miTecnico)} disabled=${trabajando}>Asignármelo</button>`}
            </div>

            <div class="flex gap-16" style=${{ flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '16px' }}>
              <div class="campo" style=${{ flex: '0 1 220px', marginBottom: 0 }}>
                <label>Reprogramar plazo (nueva fecha y hora)</label>
                <input type="datetime-local" value=${nuevoPlazo} onInput=${(e) => setNuevoPlazo(e.target.value)} />
              </div>
              <div class="campo" style=${{ flex: '1 1 240px', marginBottom: 0 }}>
                <label>Motivo (obligatorio)</label>
                <input type="text" value=${motivoPlazo} onInput=${(e) => setMotivoPlazo(e.target.value)} placeholder="ej: el cliente pidió que vayamos el sábado" />
              </div>
              <button class="btn btn-secundario" onClick=${reprogramarPlazo} disabled=${trabajando || !nuevoPlazo}>Reprogramar</button>
            </div>`}

          ${siguientes.length > 0 && html`
            <div class="flex gap-16" style=${{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <div class="campo" style=${{ flex: '0 1 200px', marginBottom: 0 }}>
                <label>Cambiar estado</label>
                <select value=${nuevoEstado} onChange=${(e) => setNuevoEstado(e.target.value)}>
                  <option value="">— Elegir —</option>
                  ${siguientes.map((e) => html`<option key=${e} value=${e}>${reclamo.estado === 'resuelto' && e === 'en_proceso' ? 'Reabrir (En proceso)' : ESTADOS_RECLAMO[e].etiqueta}</option>`)}
                </select>
              </div>
              <div class="campo" style=${{ flex: '1 1 260px', marginBottom: 0 }}>
                <label>${nuevoEstado === 'resuelto' ? 'Solución aplicada (obligatorio)' : nuevoEstado === 'cancelado' ? 'Motivo (obligatorio)' : 'Comentario (opcional)'}</label>
                <input type="text" value=${textoEstado} onInput=${(e) => setTextoEstado(e.target.value)} />
              </div>
              <button class="btn btn-principal" onClick=${cambiarEstado} disabled=${trabajando || !nuevoEstado}>Aplicar</button>
            </div>`}
        </div>`}

      <div class="card">
        <div class="card-titulo">Seguimiento (${seguimientos.length})</div>

        ${puedeGestionar && !finalizado && html`
          <div style=${{ marginBottom: '16px' }}>
            <textarea value=${nota} onInput=${(e) => setNota(e.target.value)} rows="2" placeholder="Agregar una nota de seguimiento (llamada al cliente, visita, diagnóstico…)" style=${{ width: '100%' }}></textarea>
            <div style=${{ textAlign: 'right', marginTop: '6px' }}>
              <button class="btn btn-principal" onClick=${agregarNota} disabled=${trabajando || !nota.trim()}>Agregar nota</button>
            </div>
          </div>`}

        ${seguimientos.length === 0
          ? html`<p class="texto-secundario">Sin seguimientos todavía.</p>`
          : seguimientos.slice().reverse().map((s) => html`
              <div key=${s.id} style=${{ display: 'flex', gap: '12px', padding: '10px 0', borderTop: '1px solid var(--color-borde)' }}>
                <i class="fa-solid ${ICONO_SEGUIMIENTO[s.tipo] ?? 'fa-circle'} texto-secundario" style=${{ marginTop: '4px', width: '16px' }}></i>
                <div style=${{ flex: 1 }}>
                  <div style=${{ whiteSpace: 'pre-wrap' }}>${s.texto}</div>
                  <div class="texto-secundario" style=${{ fontSize: 'var(--texto-etiqueta)' }}>${fmtFechaHoraReclamo(s.fecha)} · ${s.usuarioEmail ?? s.usuarioId}</div>
                </div>
              </div>`)}
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------
// Fila compartida (tabla global y tarjeta de la ficha)
// ---------------------------------------------------------------------

function FilaReclamo({ r, nombreCliente, razonSocial, mostrarCliente, onClick }) {
  return html`
    <tr style=${{ borderBottom: '1px solid var(--color-borde)', cursor: 'pointer' }} onClick=${onClick}>
      <td style=${estiloTd} class="mono">${r.numero}</td>
      <td style=${estiloTd}>
        <div>${r.asunto}</div>
        <div class="texto-secundario">${CATEGORIAS_RECLAMO[r.categoria] ?? r.categoria}</div>
      </td>
      ${mostrarCliente && html`<${React.Fragment}>
        <td style=${estiloTd}>${nombreCliente ?? '—'}</td>
        <td style=${estiloTd} class="texto-secundario">${razonSocial || '—'}</td>
      <//>`}
      <td style=${estiloTd}><${EtiquetaPrioridadReclamo} prioridad=${r.prioridad} /></td>
      <td style=${estiloTd}><${EtiquetaEstadoReclamo} estado=${r.estado} /></td>
      <td style=${estiloTd} class="texto-secundario">${r.asignadoA ?? 'Sin asignar'}</td>
      <td style=${estiloTd} class="texto-secundario">
        ${fmtFechaHoraReclamo(r.fechaCreacion)}
        <div><${PuntoPlazo} reclamo=${r} conTexto=${true} /></div>
      </td>
    </tr>
  `;
}

// ---------------------------------------------------------------------
// Tarjeta en la ficha del cliente
// ---------------------------------------------------------------------

function TarjetaReclamosCliente({ clienteId, rol }) {
  const reclamos = useReclamosCliente(clienteId);
  const [mostrarAlta, setMostrarAlta] = useState(false);
  const [abierto, setAbierto] = useState(null);
  const [creado, setCreado] = useState(null);
  const puedeGestionar = puedeGestionarReclamos(rol);

  if (abierto) {
    return html`<div style=${{ marginBottom: '16px' }}><${DetalleReclamo} reclamoId=${abierto} rol=${rol} volver=${() => setAbierto(null)} /></div>`;
  }

  const abiertos = reclamos.filter((r) => ESTADOS_RECLAMO_ABIERTOS.includes(r.estado)).length;

  return html`
    <div style=${{ marginBottom: '16px' }}>
      ${mostrarAlta && html`
        <${FormularioReclamo}
          clienteIdFijo=${clienteId}
          onCancelar=${() => setMostrarAlta(false)}
          onCompletado=${(n) => { setMostrarAlta(false); setCreado(n); }}
        />`}
      <div class="card" style=${{ padding: 0 }}>
        <div class="flex items-center justify-between" style=${{ padding: '16px' }}>
          <div class="card-titulo" style=${{ margin: 0 }}>Reclamos (${reclamos.length}${abiertos > 0 ? ` · ${abiertos} abiertos` : ''})</div>
          ${puedeGestionar && html`
            <button class="btn btn-secundario" onClick=${() => { setCreado(null); setMostrarAlta(true); }}>
              <i class="fa-solid fa-plus"></i> Nuevo reclamo
            </button>`}
        </div>
        ${creado && html`<div style=${{ padding: '0 16px 12px', color: 'var(--estado-activo)' }}>Reclamo ${creado} creado.</div>`}
        ${reclamos.length === 0
          ? html`<p class="texto-secundario" style=${{ padding: '0 16px 16px', margin: 0 }}>Este cliente no tiene reclamos registrados.</p>`
          : html`
              <table style=${{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style=${{ borderBottom: '1px solid var(--color-borde)', textAlign: 'left' }}>
                    <th style=${estiloTh}>Nº</th>
                    <th style=${estiloTh}>Asunto</th>
                    <th style=${estiloTh}>Prioridad</th>
                    <th style=${estiloTh}>Estado</th>
                    <th style=${estiloTh}>Asignado</th>
                    <th style=${estiloTh}>Creado</th>
                  </tr>
                </thead>
                <tbody>
                  ${reclamos.map((r) => html`<${FilaReclamo} key=${r.id} r=${r} mostrarCliente=${false} onClick=${() => setAbierto(r.id)} />`)}
                </tbody>
              </table>`}
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------
// Módulo global
// ---------------------------------------------------------------------

function TarjetaResumenReclamo({ titulo, valor, color, onClick, activa }) {
  return html`
    <div class="card" style=${{ flex: '1 1 140px', cursor: onClick ? 'pointer' : 'default', outline: activa ? '2px solid var(--color-naranja)' : 'none' }} onClick=${onClick}>
      <div class="texto-secundario">${titulo}</div>
      <div style=${{ fontSize: '28px', fontWeight: 600, color: color ?? 'inherit' }}>${valor}</div>
    </div>
  `;
}

function ModuloReclamos({ usuarioId, rol, navegarACliente }) {
  const [limite, setLimite] = useState(300);
  const [fechaDesde, setFechaDesde] = useState('');
  const [fechaHasta, setFechaHasta] = useState('');
  const { reclamos, cargando, error } = useReclamosGlobal(limite, fechaDesde);
  const nombresClientes = useNombresClientesGlobal();
  const razonesSociales = useRazonesSocialesGlobal();
  const [filtroEstado, setFiltroEstado] = useState('abiertos');
  const [filtroPrioridad, setFiltroPrioridad] = useState('todas');
  const [soloMios, setSoloMios] = useState(false);
  const [busqueda, setBusqueda] = useState('');
  const [mostrarAlta, setMostrarAlta] = useState(false);
  const [abierto, setAbierto] = useState(null);
  const [creado, setCreado] = useState(null);
  const [mostrarTecnicos, setMostrarTecnicos] = useState(false);
  const [vista, setVista] = useState('lista');
  const [mostrarTarifario, setMostrarTarifario] = useState(false);
  const puedeGestionar = puedeGestionarReclamos(rol);

  const resumen = useMemo(() => {
    const r = { abiertos: 0, proceso: 0, vencidos: 0, porVencer: 0, resueltos: 0, sinAsignar: 0 };
    reclamos.forEach((x) => {
      if (ESTADOS_RECLAMO_ABIERTOS.includes(x.estado)) {
        r.abiertos += 1;
        if (x.estado === 'en_proceso') r.proceso += 1;
        if (!x.asignadoA) r.sinAsignar += 1;
        if (reclamoVencido(x)) r.vencidos += 1;
        if (estadoPlazoReclamo(x) === 'amarillo') r.porVencer += 1;
      }
      if (x.estado === 'resuelto') r.resueltos += 1;
    });
    return r;
  }, [reclamos]);

  const filtrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return reclamos.filter((r) => {
      if (filtroEstado === 'abiertos' && !ESTADOS_RECLAMO_ABIERTOS.includes(r.estado)) return false;
      if (filtroEstado === 'vencidos' && !reclamoVencido(r)) return false;
      if (filtroEstado === 'por_vencer' && estadoPlazoReclamo(r) !== 'amarillo') return false;
      if (!['abiertos', 'todos', 'vencidos', 'por_vencer'].includes(filtroEstado) && r.estado !== filtroEstado) return false;
      if (filtroPrioridad !== 'todas' && r.prioridad !== filtroPrioridad) return false;
      if (fechaHasta) {
        const f = fechaDeReclamo(r.fechaCreacion);
        if (f && f > new Date(fechaHasta + 'T23:59:59.999')) return false;
      }
      if (soloMios && (r.asignadoEmail ?? '').toLowerCase() !== emailActualReclamos()) return false;
      if (q) {
        const cli = (nombresClientes[r.clienteId] ?? '').toLowerCase();
        const razon = (razonesSociales[r.clienteId] ?? '').toLowerCase();
        if (![r.numero, r.asunto, r.asignadoA, cli, razon].some((v) => v && String(v).toLowerCase().includes(q))) return false;
      }
      return true;
    });
  }, [reclamos, filtroEstado, filtroPrioridad, fechaHasta, soloMios, busqueda, nombresClientes, razonesSociales, usuarioId]);

  if (abierto) {
    return html`<${DetalleReclamo} reclamoId=${abierto} rol=${rol} volver=${() => setAbierto(null)} navegarACliente=${navegarACliente} />`;
  }

  if (vista === 'cobros' && puedeGestionarCobros(rol)) {
    return html`
      <div>
        <div class="flex items-center justify-between gap-16" style=${{ marginBottom: '16px' }}>
          <h1 style=${{ fontSize: 'var(--texto-titulo-principal)', margin: 0 }}>Cobros de reclamos</h1>
          <div class="flex gap-8">
            <button class="btn btn-secundario" onClick=${() => setMostrarTarifario(!mostrarTarifario)}>
              <i class="fa-solid fa-tags"></i> Tarifario
            </button>
            <button class="btn btn-secundario" onClick=${() => setVista('lista')}>← Volver a reclamos</button>
          </div>
        </div>
        ${mostrarTarifario && html`<${PanelTarifario} onCerrar=${() => setMostrarTarifario(false)} />`}
        <${InformeCobros} onAbrir=${(id) => { setVista('lista'); setAbierto(id); }} />
      </div>
    `;
  }

  return html`
    <div>
      <div class="flex items-center justify-between gap-16" style=${{ marginBottom: '16px' }}>
        <h1 style=${{ fontSize: 'var(--texto-titulo-principal)', margin: 0 }}>Reclamos</h1>
        <div class="flex gap-8">
          ${puedeGestionarCobros(rol) && html`
            <button class="btn btn-secundario" onClick=${() => setVista('cobros')}>
              <i class="fa-solid fa-sack-dollar"></i> Cobros
            </button>
            <button class="btn btn-secundario" onClick=${() => setMostrarTarifario(!mostrarTarifario)}>
              <i class="fa-solid fa-tags"></i> Tarifario
            </button>`}
          ${puedeAdministrarTecnicos(rol) && html`
            <button class="btn btn-secundario" onClick=${() => setMostrarTecnicos(!mostrarTecnicos)}>
              <i class="fa-solid fa-user-gear"></i> Técnicos
            </button>`}
          ${puedeGestionar && html`
            <button class="btn btn-principal" onClick=${() => { setCreado(null); setMostrarAlta(true); }}>
              <i class="fa-solid fa-plus"></i> Nuevo reclamo
            </button>`}
        </div>
      </div>

      ${mostrarTecnicos && html`<${PanelTecnicos} onCerrar=${() => setMostrarTecnicos(false)} />`}
      ${mostrarTarifario && html`<${PanelTarifario} onCerrar=${() => setMostrarTarifario(false)} />`}

      ${mostrarAlta && html`
        <${FormularioReclamo}
          onCancelar=${() => setMostrarAlta(false)}
          onCompletado=${(n) => { setMostrarAlta(false); setCreado(n); }}
        />`}
      ${creado && html`<div class="card" style=${{ marginBottom: '16px', color: 'var(--estado-activo)' }}>Reclamo ${creado} creado correctamente.</div>`}

      <div class="flex gap-16" style=${{ flexWrap: 'wrap', marginBottom: '16px' }}>
        <${TarjetaResumenReclamo} titulo="Abiertos" valor=${resumen.abiertos} activa=${filtroEstado === 'abiertos'} onClick=${() => setFiltroEstado('abiertos')} />
        <${TarjetaResumenReclamo} titulo="Por vencer" valor=${resumen.porVencer} color=${resumen.porVencer > 0 ? COLORES_SEMAFORO.amarillo : undefined} activa=${filtroEstado === 'por_vencer'} onClick=${() => setFiltroEstado('por_vencer')} />
        <${TarjetaResumenReclamo} titulo="Plazo vencido" valor=${resumen.vencidos} color=${resumen.vencidos > 0 ? 'var(--estado-suspendido)' : undefined} activa=${filtroEstado === 'vencidos'} onClick=${() => setFiltroEstado('vencidos')} />
        <${TarjetaResumenReclamo} titulo="Sin asignar" valor=${resumen.sinAsignar} color=${resumen.sinAsignar > 0 ? 'var(--estado-pendiente)' : undefined} />
        <${TarjetaResumenReclamo} titulo="En proceso" valor=${resumen.proceso} activa=${filtroEstado === 'en_proceso'} onClick=${() => setFiltroEstado('en_proceso')} />
        <${TarjetaResumenReclamo} titulo="Resueltos (por cerrar)" valor=${resumen.resueltos} activa=${filtroEstado === 'resuelto'} onClick=${() => setFiltroEstado('resuelto')} />
      </div>

      <div class="card" style=${{ marginBottom: '16px' }}>
        <div class="flex gap-16" style=${{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div class="campo" style=${{ flex: '1 1 220px', marginBottom: 0 }}>
            <label>Buscar</label>
            <input type="text" placeholder="Número, asunto, cliente, razón social o técnico…" value=${busqueda} onInput=${(e) => setBusqueda(e.target.value)} />
          </div>
          <div class="campo" style=${{ flex: '0 1 200px', marginBottom: 0 }}>
            <label>Estado</label>
            <select value=${filtroEstado} onChange=${(e) => setFiltroEstado(e.target.value)}>
              <option value="abiertos">Abiertos (sin finalizar)</option>
              <option value="por_vencer">Por vencer (amarillo)</option>
              <option value="vencidos">Con plazo vencido (rojo)</option>
              <option value="todos">Todos</option>
              ${Object.entries(ESTADOS_RECLAMO).map(([v, info]) => html`<option key=${v} value=${v}>${info.etiqueta}</option>`)}
            </select>
          </div>
          <div class="campo" style=${{ flex: '0 1 160px', marginBottom: 0 }}>
            <label>Prioridad</label>
            <select value=${filtroPrioridad} onChange=${(e) => setFiltroPrioridad(e.target.value)}>
              <option value="todas">Todas</option>
              ${Object.entries(PRIORIDADES_RECLAMO).map(([v, info]) => html`<option key=${v} value=${v}>${info.etiqueta}</option>`)}
            </select>
          </div>
          <div class="campo" style=${{ flex: '0 1 150px', marginBottom: 0 }}>
            <label>Creado desde</label>
            <input type="date" value=${fechaDesde} onInput=${(e) => setFechaDesde(e.target.value)} />
          </div>
          <div class="campo" style=${{ flex: '0 1 150px', marginBottom: 0 }}>
            <label>Creado hasta</label>
            <input type="date" value=${fechaHasta} onInput=${(e) => setFechaHasta(e.target.value)} />
          </div>
          ${(fechaDesde || fechaHasta) && html`<button class="btn btn-secundario" onClick=${() => { setFechaDesde(''); setFechaHasta(''); }}>Quitar fechas</button>`}
          <label style=${{ display: 'flex', alignItems: 'center', gap: '6px', paddingBottom: '8px' }}>
            <input type="checkbox" checked=${soloMios} onChange=${(e) => setSoloMios(e.target.checked)} /> Asignados a mí
          </label>
        </div>
      </div>

      <div class="card" style=${{ padding: 0 }}>
        ${error && html`<div class="login-error" style=${{ margin: '16px' }}>${error}</div>`}
        ${cargando
          ? html`<div style=${{ padding: '32px', textAlign: 'center' }} class="texto-secundario">Cargando reclamos…</div>`
          : filtrados.length === 0
          ? html`<div style=${{ padding: '32px', textAlign: 'center' }} class="texto-secundario">No hay reclamos con estos filtros.</div>`
          : html`
              <table style=${{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style=${{ borderBottom: '1px solid var(--color-borde)', textAlign: 'left' }}>
                    <th style=${estiloTh}>Nº</th>
                    <th style=${estiloTh}>Asunto</th>
                    <th style=${estiloTh}>Cliente</th>
                    <th style=${estiloTh}>Razón social</th>
                    <th style=${estiloTh}>Prioridad</th>
                    <th style=${estiloTh}>Estado</th>
                    <th style=${estiloTh}>Asignado</th>
                    <th style=${estiloTh}>Creado</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtrados.map((r) => html`<${FilaReclamo} key=${r.id} r=${r} mostrarCliente=${true} nombreCliente=${nombresClientes[r.clienteId]} razonSocial=${razonesSociales[r.clienteId]} onClick=${() => setAbierto(r.id)} />`)}
                </tbody>
              </table>`}
        ${!cargando && reclamos.length >= limite && html`
          <div class="flex items-center justify-between" style=${{ padding: '12px 16px', borderTop: '1px solid var(--color-borde)' }}>
            <span class="texto-secundario">Se cargaron los últimos ${reclamos.length} reclamos.</span>
            <button class="btn" onClick=${() => setLimite((l) => l + 300)}>Cargar más</button>
          </div>`}
      </div>
    </div>
  `;
}
