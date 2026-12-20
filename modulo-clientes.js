// modulo-clientes.js — Tabla de clientes + ficha consolidada.
// Se carga después de app.js (usa `html`, `db`, componentes compartidos).

const ESTADOS_CLIENTE = {
  activo: { etiqueta: 'Activo', clase: 'etiqueta-activo' },
  pendiente: { etiqueta: 'Pendiente de instalación', clase: 'etiqueta-pendiente' },
  suspendido: { etiqueta: 'Suspendido', clase: 'etiqueta-suspendido' },
  baja: { etiqueta: 'Dado de baja', clase: 'etiqueta-inactivo' },
};

function EtiquetaEstadoCliente({ estado }) {
  const info = ESTADOS_CLIENTE[estado] ?? { etiqueta: estado, clase: 'etiqueta-info' };
  return html`<span class="etiqueta-estado ${info.clase}">${info.etiqueta}</span>`;
}

// ---------------------------------------------------------------------
// Hook de datos: carga paginada + filtros. Nunca trae "todos los
// clientes" de una — sección 30 de los lineamientos (rendimiento).
// ---------------------------------------------------------------------

function useClientes({ estadoFiltro, busqueda, limite }) {
  const [crudos, setCrudos] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);
  const [total, setTotal] = useState(null);
  const estadoPrevio = React.useRef(null);

  const hayBusqueda = !!busqueda?.trim();
  const porEstado = !!estadoFiltro && estadoFiltro !== 'todos';

  // Sin filtro de estado: Firestore ordena por nombre y se pagina de a
  // `limite` (al buscar se trae un lote grande para buscar en todos).
  // Con filtro de estado: se trae el lote completo SIN orderBy y se ordena
  // acá, porque where + orderBy en otro campo exige un índice compuesto
  // que hay que crear a mano en la consola de Firebase.
  const limiteConsulta = porEstado ? 1000 : (hayBusqueda ? 1000 : limite);

  useEffect(() => {
    // Solo se muestra "Cargando…" al cambiar de filtro de estado, no al
    // pedir más filas ni al escribir (evita parpadeo de la tabla).
    if (estadoPrevio.current !== estadoFiltro) {
      setCargando(true);
      estadoPrevio.current = estadoFiltro;
    }
    setError(null);

    const base = db.collection('clientes');
    const consulta = porEstado
      ? base.where('estadoComercial', '==', estadoFiltro).limit(limiteConsulta)
      : base.orderBy('nombre').limit(limiteConsulta);

    const unsub = consulta.onSnapshot(
      (snap) => {
        setCrudos(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        setCargando(false);
      },
      (err) => {
        setCrudos([]);
        setError(
          err.code === 'permission-denied'
            ? 'Sin permisos para leer clientes: tu usuario no tiene un rol asignado todavía (revisá roleSync.js) o cerrá y volvé a iniciar sesión.'
            : 'No fue posible cargar la lista de clientes.'
        );
        setCargando(false);
        console.error(err);
      }
    );

    return unsub;
  }, [estadoFiltro, limiteConsulta]);

  // Total real de clientes (con el filtro de estado aplicado).
  useEffect(() => {
    let vivo = true;
    let q = db.collection('clientes');
    if (porEstado) q = q.where('estadoComercial', '==', estadoFiltro);
    contarDocumentos(q)
      .then((n) => { if (vivo) setTotal(n); })
      .catch(() => { if (vivo) setTotal(null); });
    return () => { vivo = false; };
  }, [estadoFiltro]);

  // Con filtro de estado el orden por nombre se hace en el navegador
  const ordenados = useMemo(() => {
    if (!porEstado) return crudos;
    return crudos.slice().sort((x, y) => String(x.nombre ?? '').localeCompare(String(y.nombre ?? ''), 'es'));
  }, [crudos, porEstado]);

  const clientes = useMemo(() => {
    if (hayBusqueda) {
      const q = busqueda.trim().toLowerCase();
      return ordenados.filter((c) =>
        [c.nombre, c.razonSocial, c.nombreFantasia, c.codigo, c.documento, c.ruc]
          .some((v) => v && String(v).toLowerCase().includes(q))
      );
    }
    return porEstado ? ordenados.slice(0, limite) : ordenados;
  }, [ordenados, busqueda, hayBusqueda, porEstado, limite]);

  const hayMas = !hayBusqueda && (porEstado ? ordenados.length > limite : crudos.length >= limite);

  return { clientes, cargando, error, total, hayMas };
}

// ---------------------------------------------------------------------
// Tabla de clientes
// ---------------------------------------------------------------------

// Persona física / jurídica. Clientes viejos no tienen el campo guardado:
// se infiere (con razón social o tipo "corporativo" => jurídica).
function tipoPersonaDe(c) {
  return c.tipoPersona ?? ((c.razonSocial || c.tipoCliente === 'corporativo') ? 'juridica' : 'fisica');
}

function SelectorTipoPersona({ valor, onCambio }) {
  const opcion = (v, etiqueta) => html`
    <label style=${{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginRight: '20px', marginBottom: 0, cursor: 'pointer' }}>
      <input type="radio" name="tipoPersona" value=${v} checked=${valor === v} onChange=${() => onCambio(v)} style=${{ width: 'auto' }} />
      ${etiqueta}
    </label>
  `;
  return html`
    <div class="campo">
      <label>Tipo de persona</label>
      <div>
        ${opcion('fisica', 'Persona física')}
        ${opcion('juridica', 'Persona jurídica')}
      </div>
    </div>
  `;
}

function FormularioAltaCliente({ usuarioId, onCompletado, onCancelar }) {
  const [form, setForm] = useState({
    codigo: `CLI-${Date.now().toString().slice(-6)}`,
    nombre: '', documento: '', ruc: '', tipoCliente: 'residencial', tipoPersona: 'fisica',
    razonSocial: '', nombreFantasia: '',
    telefono: '', email: '', direccion: '', ciudad: '', zona: '',
  });
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState(null);

  const set = (campo) => (e) => setForm((f) => ({ ...f, [campo]: e.target.value }));

  const confirmar = async (e) => {
    e.preventDefault();
    if (!form.nombre.trim() || !form.documento.trim()) {
      setError('Nombre y documento son obligatorios.');
      return;
    }
    if (form.tipoPersona === 'juridica' && !form.razonSocial.trim()) {
      setError('Una persona jurídica debe tener razón social.');
      return;
    }

    setEnviando(true);
    setError(null);
    try {
      await db.collection('clientes').add({
        ...form,
        ruc: form.ruc || null,
        email: form.email || null,
        razonSocial: form.razonSocial.trim() || null,
        nombreFantasia: form.nombreFantasia.trim() || null,
        coordenadas: null,
        estadoComercial: 'pendiente',
        ejecutivoResponsable: usuarioId,
        fechaAlta: firebase.firestore.FieldValue.serverTimestamp(),
        fechaBaja: null,
        motivoBaja: null,
        observaciones: '',
        ultimaModificacion: { usuarioId, fecha: firebase.firestore.FieldValue.serverTimestamp() },
      });
      onCompletado();
    } catch (err) {
      setError(
        err.code === 'permission-denied'
          ? 'Tu usuario no tiene permiso para crear clientes (revisá que tenga un rol asignado — ver roleSync.js).'
          : 'No fue posible crear el cliente. Intente nuevamente.'
      );
      console.error(err);
    } finally {
      setEnviando(false);
    }
  };

  return html`
    <div class="card" style=${{ maxWidth: '620px', marginBottom: '16px' }}>
      <div class="card-titulo">Nuevo cliente</div>

      ${error && html`<div class="login-error">${error}</div>`}

      <form onSubmit=${confirmar}>
        <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Código</label>
            <input type="text" value=${form.codigo} onInput=${set('codigo')} class="mono" />
          </div>
          <div class="campo" style=${{ flex: '2 1 260px' }}>
            <label>Nombre completo</label>
            <input type="text" value=${form.nombre} onInput=${set('nombre')} required />
          </div>
        </div>

        <${SelectorTipoPersona} valor=${form.tipoPersona} onCambio=${(v) => setForm((f) => ({ ...f, tipoPersona: v }))} />

        <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Documento</label>
            <input type="text" value=${form.documento} onInput=${set('documento')} required />
          </div>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>RUC (opcional)</label>
            <input type="text" value=${form.ruc} onInput=${set('ruc')} />
          </div>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Tipo de cliente</label>
            <select value=${form.tipoCliente} onChange=${set('tipoCliente')}>
              <option value="residencial">Residencial</option>
              <option value="corporativo">Corporativo</option>
              <option value="otro">Otro</option>
            </select>
          </div>
        </div>

        ${html`
          <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
            <div class="campo" style=${{ flex: '1 1 260px' }}>
              <label>Razón social ${form.tipoPersona === 'juridica' ? '(obligatoria)' : '(opcional)'}</label>
              <input type="text" value=${form.razonSocial} onInput=${set('razonSocial')} placeholder="Nombre legal registrado" required=${form.tipoPersona === 'juridica'} />
            </div>
            <div class="campo" style=${{ flex: '1 1 200px' }}>
              <label>Nombre de fantasía</label>
              <input type="text" value=${form.nombreFantasia} onInput=${set('nombreFantasia')} placeholder="Nombre comercial (opcional)" />
            </div>
          </div>
        `}

        <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Teléfono</label>
            <input type="tel" value=${form.telefono} onInput=${set('telefono')} />
          </div>
          <div class="campo" style=${{ flex: '1 1 200px' }}>
            <label>Correo (opcional)</label>
            <input type="email" value=${form.email} onInput=${set('email')} />
          </div>
        </div>

        <div class="campo">
          <label>Dirección</label>
          <input type="text" value=${form.direccion} onInput=${set('direccion')} />
        </div>

        <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Ciudad</label>
            <input type="text" value=${form.ciudad} onInput=${set('ciudad')} />
          </div>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Zona</label>
            <input type="text" value=${form.zona} onInput=${set('zona')} />
          </div>
        </div>

        <div class="flex justify-between">
          <button type="button" class="btn btn-secundario" onClick=${onCancelar} disabled=${enviando}>Cancelar</button>
          <button type="submit" class="btn btn-principal" disabled=${enviando}>
            ${enviando ? 'Creando…' : 'Crear cliente'}
          </button>
        </div>
      </form>
    </div>
  `;
}

function TablaClientes({ onSeleccionar, usuarioId }) {
  const [estadoFiltro, setEstadoFiltro] = useState('todos');
  const [busqueda, setBusqueda] = useState('');
  const [mostrarAlta, setMostrarAlta] = useState(false);
  const [limite, setLimite] = useState(50);
  const { clientes, cargando, error, total, hayMas } = useClientes({ estadoFiltro, busqueda, limite });

  return html`
    <div>
      <div class="flex items-center justify-between gap-16" style=${{ marginBottom: '16px' }}>
        <h1 style=${{ fontSize: 'var(--texto-titulo-principal)', margin: 0 }}>Clientes</h1>
        <button class="btn btn-principal" onClick=${() => setMostrarAlta(true)}>
          <i class="fa-solid fa-plus"></i> Crear cliente
        </button>
      </div>

      ${mostrarAlta && html`
        <${FormularioAltaCliente}
          usuarioId=${usuarioId}
          onCancelar=${() => setMostrarAlta(false)}
          onCompletado=${() => setMostrarAlta(false)}
        />
      `}

      <div class="card" style=${{ marginBottom: '16px' }}>
        <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
          <div class="campo" style=${{ flex: '1 1 240px', marginBottom: 0 }}>
            <label>Buscar</label>
            <input
              type="text"
              placeholder="Nombre, razón social, código, documento o RUC…"
              value=${busqueda}
              onInput=${(e) => setBusqueda(e.target.value)}
            />
          </div>
          <div class="campo" style=${{ flex: '0 1 220px', marginBottom: 0 }}>
            <label>Estado</label>
            <select value=${estadoFiltro} onChange=${(e) => { setEstadoFiltro(e.target.value); setLimite(50); }}>
              <option value="todos">Todos</option>
              <option value="activo">Activos</option>
              <option value="pendiente">Pendientes de instalación</option>
              <option value="suspendido">Suspendidos</option>
              <option value="baja">Dados de baja</option>
            </select>
          </div>
        </div>
      </div>

      <div class="card" style=${{ padding: 0 }}>
        ${error && html`<div class="login-error" style=${{ margin: '16px' }}>${error}</div>`}

        ${cargando
          ? html`<div style=${{ padding: '32px', textAlign: 'center' }} class="texto-secundario">Cargando clientes…</div>`
          : clientes.length === 0
          ? html`<div style=${{ padding: '32px', textAlign: 'center' }} class="texto-secundario">No se encontraron clientes con estos filtros.</div>`
          : html`
              <table style=${{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style=${{ borderBottom: '1px solid var(--color-borde)', textAlign: 'left' }}>
                    <th style=${estiloTh}>Código</th>
                    <th style=${estiloTh}>Cliente</th>
                    <th style=${estiloTh}>Razón social</th>
                    <th style=${estiloTh}>Documento</th>
                    <th style=${estiloTh}>Ciudad / Zona</th>
                    <th style=${estiloTh}>Estado</th>
                    <th style=${estiloTh}></th>
                  </tr>
                </thead>
                <tbody>
                  ${clientes.map(
                    (c) => html`
                      <tr key=${c.id} style=${{ borderBottom: '1px solid var(--color-borde)', cursor: 'pointer' }} onClick=${() => onSeleccionar(c.id)}>
                        <td style=${estiloTd} class="mono">${c.codigo}</td>
                        <td style=${estiloTd}>${c.nombre}</td>
                        <td style=${estiloTd} class="texto-secundario">${c.razonSocial || '—'}</td>
                        <td style=${estiloTd} class="texto-secundario">${c.documento || c.ruc || '—'}</td>
                        <td style=${estiloTd} class="texto-secundario">${c.ciudad ?? '—'} ${c.zona ? `/ ${c.zona}` : ''}</td>
                        <td style=${estiloTd}><${EtiquetaEstadoCliente} estado=${c.estadoComercial} /></td>
                        <td style=${estiloTd}><i class="fa-solid fa-chevron-right texto-secundario"></i></td>
                      </tr>
                    `
                  )}
                </tbody>
              </table>
            `}

        ${!cargando && clientes.length > 0 && html`
          <div class="flex items-center justify-between gap-16" style=${{ padding: '12px 16px', borderTop: '1px solid var(--color-borde)' }}>
            <span class="texto-secundario">
              ${busqueda.trim()
                ? `${clientes.length} resultado(s) de la búsqueda`
                : `Mostrando ${clientes.length}${total != null ? ` de ${total}` : ''} clientes`}
            </span>
            ${hayMas && html`
              <button class="btn" onClick=${() => setLimite((l) => l + 50)}>Cargar más</button>
            `}
          </div>
        `}
      </div>
    </div>
  `;
}

// estiloTh y estiloTd ya están declarados en app.js (compartidos entre módulos)

// ---------------------------------------------------------------------
// Ficha consolidada del cliente — sección 12-13 de los lineamientos
// ---------------------------------------------------------------------

function useCliente(clienteId) {
  const [cliente, setCliente] = useState(undefined);
  const [servicios, setServicios] = useState([]);

  useEffect(() => {
    const unsubCliente = db.collection('clientes').doc(clienteId).onSnapshot((doc) => {
      setCliente(doc.exists ? { id: doc.id, ...doc.data() } : null);
    });

    const unsubServicios = db.collection('servicios')
      .where('clienteId', '==', clienteId)
      .onSnapshot((snap) => {
        setServicios(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      });

    return () => { unsubCliente(); unsubServicios(); };
  }, [clienteId]);

  return { cliente, servicios };
}

function inconsistenciaFinancieroTecnico(cliente, servicios) {
  // Sección 13 de los lineamientos: alerta visible cuando el estado
  // financiero y el técnico no coinciden (ej. suspendido por mora pero
  // todavía conectado).
  const suspendidoComercial = cliente?.estadoComercial === 'suspendido';
  const algunServicioConectado = servicios.some((s) => s.estadoTecnico === 'configurado');
  return suspendidoComercial && algunServicioConectado;
}

// Las reglas de Firestore permiten modificar datos del cliente solo al
// acceso técnico (superadmin, admin_red, operador). Comercial solo puede
// tocar estado, observaciones y ejecutivo, así que no ve el botón.
function puedeEditarCliente(rol) {
  return rol === 'superadmin' || rol === 'admin_red' || rol === 'operador';
}

function FormularioEditarCliente({ cliente, usuarioId, onCancelar, onCompletado }) {
  const [form, setForm] = useState({
    nombre: cliente.nombre ?? '',
    documento: cliente.documento ?? '',
    ruc: cliente.ruc ?? '',
    tipoCliente: cliente.tipoCliente ?? 'residencial',
    tipoPersona: tipoPersonaDe(cliente),
    razonSocial: cliente.razonSocial ?? '',
    nombreFantasia: cliente.nombreFantasia ?? '',
    telefono: cliente.telefono ?? '',
    email: cliente.email ?? '',
    direccion: cliente.direccion ?? '',
    ciudad: cliente.ciudad ?? '',
    zona: cliente.zona ?? '',
    observaciones: cliente.observaciones ?? '',
  });
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState(null);

  const set = (campo) => (e) => setForm((f) => ({ ...f, [campo]: e.target.value }));

  const guardar = async (e) => {
    e.preventDefault();
    if (!form.nombre.trim() || !form.documento.trim()) {
      setError('Nombre y documento son obligatorios.');
      return;
    }
    if (form.tipoPersona === 'juridica' && !form.razonSocial.trim()) {
      setError('Una persona jurídica debe tener razón social.');
      return;
    }

    const nuevos = {
      nombre: form.nombre.trim(),
      documento: form.documento.trim(),
      ruc: form.ruc.trim() || null,
      tipoCliente: form.tipoCliente,
      tipoPersona: form.tipoPersona,
      telefono: form.telefono.trim(),
      email: form.email.trim() || null,
      direccion: form.direccion.trim(),
      ciudad: form.ciudad.trim(),
      zona: form.zona.trim(),
      observaciones: form.observaciones.trim(),
    };
    // Razón social obligatoria solo para persona jurídica (validado arriba);
    // en una persona física puede cargarse igual y nunca se borra sola.
    nuevos.razonSocial = form.razonSocial.trim() || null;
    nuevos.nombreFantasia = form.nombreFantasia.trim() || null;

    // Se envían solo los campos que cambiaron (null, undefined y '' cuentan igual).
    const cambios = {};
    Object.entries(nuevos).forEach(([campo, valor]) => {
      if ((cliente[campo] ?? '') !== (valor ?? '')) cambios[campo] = valor;
    });

    if (Object.keys(cambios).length === 0) {
      setError('No hay cambios para guardar.');
      return;
    }

    setEnviando(true);
    setError(null);
    try {
      await db.collection('clientes').doc(cliente.id).update({
        ...cambios,
        ultimaModificacion: { usuarioId, fecha: firebase.firestore.FieldValue.serverTimestamp() },
      });
      onCompletado();
    } catch (err) {
      setError(
        err.code === 'permission-denied'
          ? 'Tu rol no tiene permiso para modificar los datos del cliente.'
          : 'No fue posible guardar los cambios. Intente nuevamente.'
      );
      console.error(err);
    } finally {
      setEnviando(false);
    }
  };

  return html`
    <div class="card" style=${{ maxWidth: '620px', marginBottom: '16px' }}>
      <div class="card-titulo">Editar datos del cliente</div>

      ${error && html`<div class="login-error">${error}</div>`}

      <form onSubmit=${guardar}>
        <div class="campo">
          <label>Nombre completo</label>
          <input type="text" value=${form.nombre} onInput=${set('nombre')} required />
        </div>

        <${SelectorTipoPersona} valor=${form.tipoPersona} onCambio=${(v) => setForm((f) => ({ ...f, tipoPersona: v }))} />

        <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Documento</label>
            <input type="text" value=${form.documento} onInput=${set('documento')} required />
          </div>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>RUC (opcional)</label>
            <input type="text" value=${form.ruc} onInput=${set('ruc')} />
          </div>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Tipo de cliente</label>
            <select value=${form.tipoCliente} onChange=${set('tipoCliente')}>
              <option value="residencial">Residencial</option>
              <option value="corporativo">Corporativo</option>
              <option value="otro">Otro</option>
            </select>
          </div>
        </div>

        ${html`
          <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
            <div class="campo" style=${{ flex: '1 1 260px' }}>
              <label>Razón social ${form.tipoPersona === 'juridica' ? '(obligatoria)' : '(opcional)'}</label>
              <input type="text" value=${form.razonSocial} onInput=${set('razonSocial')} placeholder="Nombre legal registrado" required=${form.tipoPersona === 'juridica'} />
            </div>
            <div class="campo" style=${{ flex: '1 1 200px' }}>
              <label>Nombre de fantasía</label>
              <input type="text" value=${form.nombreFantasia} onInput=${set('nombreFantasia')} placeholder="Nombre comercial (opcional)" />
            </div>
          </div>
        `}

        <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Teléfono</label>
            <input type="tel" value=${form.telefono} onInput=${set('telefono')} />
          </div>
          <div class="campo" style=${{ flex: '1 1 200px' }}>
            <label>Correo (opcional)</label>
            <input type="email" value=${form.email} onInput=${set('email')} />
          </div>
        </div>

        <div class="campo">
          <label>Dirección</label>
          <input type="text" value=${form.direccion} onInput=${set('direccion')} />
        </div>

        <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Ciudad</label>
            <input type="text" value=${form.ciudad} onInput=${set('ciudad')} />
          </div>
          <div class="campo" style=${{ flex: '1 1 160px' }}>
            <label>Zona</label>
            <input type="text" value=${form.zona} onInput=${set('zona')} />
          </div>
        </div>

        <div class="campo">
          <label>Observaciones</label>
          <textarea rows="3" value=${form.observaciones} onInput=${set('observaciones')}></textarea>
        </div>

        <div class="flex justify-between">
          <button type="button" class="btn btn-secundario" onClick=${onCancelar} disabled=${enviando}>Cancelar</button>
          <button type="submit" class="btn btn-principal" disabled=${enviando}>
            ${enviando ? 'Guardando…' : 'Guardar cambios'}
          </button>
        </div>
      </form>
    </div>
  `;
}

function FichaCliente({ clienteId, volver, usuarioId, rol }) {
  const { cliente, servicios } = useCliente(clienteId);
  const { planes: nombresPlanes, routers: nombresRouters } = useNombresPlanesYRouters();
  const [editando, setEditando] = useState(false);
  const [mostrarAlta, setMostrarAlta] = useState(false);
  const [accionEnCurso, setAccionEnCurso] = useState(null);
  const [errorAccion, setErrorAccion] = useState(null);

  const cambiarEstadoCliente = async (accion) => {
    setAccionEnCurso(accion);
    setErrorAccion(null);

    const nuevoEstadoComercial = accion === 'suspender' ? 'suspendido' : 'activo';
    const nuevoEstadoServicio = accion === 'suspender' ? 'suspendido_mora' : 'activo';
    const tipoOrden = accion === 'suspender' ? 'SUSPENDER_SERVICIO' : 'REHABILITAR_SERVICIO';
    const serviciosAfectados = servicios.filter((s) => s.estadoTecnico !== 'baja');

    try {
      const timestamp = firebase.firestore.FieldValue.serverTimestamp();
      const batch = db.batch();

      batch.update(db.collection('clientes').doc(clienteId), {
        estadoComercial: nuevoEstadoComercial,
        ultimaModificacion: { usuarioId, fecha: timestamp },
      });
      serviciosAfectados.forEach((s) => {
        batch.update(db.collection('servicios').doc(s.id), {
          estadoComercial: nuevoEstadoServicio,
          ultimaModificacion: { usuarioId, fecha: timestamp },
        });
      });
      await batch.commit();

      const ordenesBatch = db.batch();
      serviciosAfectados.forEach((s) => {
        ordenesBatch.set(db.collection('ordenes_mikrotik').doc(), {
          tipo: tipoOrden,
          servicioId: s.id,
          clienteId,
          routerId: s.routerId,
          parametros: { motivo: accion === 'suspender' ? 'suspension_manual' : 'rehabilitacion_manual' },
          estado: 'pendiente',
          pasosCompletados: [],
          usuarioSolicitante: usuarioId,
          fechaSolicitud: timestamp,
          fechaEjecucion: null,
          resultado: null,
          error: null,
        });
      });
      await ordenesBatch.commit();
    } catch (err) {
      setErrorAccion(
        err.code === 'permission-denied'
          ? 'Tu rol no tiene permiso para esta acción.'
          : 'No fue posible completar la acción. Revisá la consola para más detalle.'
      );
      console.error(err);
    } finally {
      setAccionEnCurso(null);
    }
  };

  if (cliente === undefined) {
    return html`<div class="texto-secundario">Cargando ficha del cliente…</div>`;
  }

  if (cliente === null) {
    return html`
      <div class="card">
        <p>Este cliente no existe o fue removido.</p>
        <button class="btn btn-secundario" onClick=${volver}>Volver</button>
      </div>
    `;
  }

  const hayInconsistencia = inconsistenciaFinancieroTecnico(cliente, servicios);

  return html`
    <div>
      <div class="flex items-center gap-8" style=${{ marginBottom: '16px' }}>
        <button class="btn btn-secundario" onClick=${volver}><i class="fa-solid fa-arrow-left"></i></button>
        <h1 style=${{ fontSize: 'var(--texto-titulo-principal)', margin: 0 }}>${cliente.nombre}</h1>
        <span class="mono texto-secundario">${cliente.codigo}</span>
      </div>

      ${hayInconsistencia && html`
        <div class="card" style=${{ borderColor: 'var(--estado-suspendido)', background: 'rgba(220,38,38,0.05)', marginBottom: '16px' }}>
          <div class="flex items-center gap-8" style=${{ color: 'var(--estado-suspendido)', fontWeight: 600 }}>
            <i class="fa-solid fa-triangle-exclamation"></i>
            Inconsistencia detectada: el cliente está suspendido por mora pero tiene un servicio marcado como configurado.
          </div>
        </div>
      `}

      ${errorAccion && html`<div class="login-error" style=${{ marginBottom: '16px' }}>${errorAccion}</div>`}

      <div class="flex gap-16" style=${{ flexWrap: 'wrap', marginBottom: '16px' }}>
        <button
          class="btn btn-advertencia"
          onClick=${() => cambiarEstadoCliente('suspender')}
          disabled=${!!accionEnCurso || cliente.estadoComercial === 'suspendido' || servicios.length === 0}
        >
          <i class="fa-solid fa-ban"></i> ${accionEnCurso === 'suspender' ? 'Suspendiendo…' : 'Suspender'}
        </button>
        <button
          class="btn btn-positivo"
          onClick=${() => cambiarEstadoCliente('rehabilitar')}
          disabled=${!!accionEnCurso || cliente.estadoComercial !== 'suspendido'}
        >
          <i class="fa-solid fa-check"></i> ${accionEnCurso === 'rehabilitar' ? 'Rehabilitando…' : 'Rehabilitar'}
        </button>
        <button class="btn btn-secundario" disabled title="Próximamente"><i class="fa-solid fa-clock-rotate-left"></i> Ver historial</button>
        ${puedeEditarCliente(rol) && html`
          <button class="btn btn-secundario" onClick=${() => setEditando(true)} disabled=${editando}>
            <i class="fa-solid fa-pen"></i> Editar datos
          </button>
        `}
      </div>

      ${editando
        ? html`
            <${FormularioEditarCliente}
              cliente=${cliente}
              usuarioId=${usuarioId}
              onCancelar=${() => setEditando(false)}
              onCompletado=${() => setEditando(false)}
            />
          `
        : html`
            <div class="card" style=${{ marginBottom: '16px' }}>
              <div class="card-titulo">Información general</div>
              <div class="flex gap-16" style=${{ flexWrap: 'wrap' }}>
                <${CampoInfo} etiqueta="Tipo de persona" valor=${tipoPersonaDe(cliente) === 'juridica' ? 'Persona jurídica' : 'Persona física'} />
                ${cliente.razonSocial && html`<${CampoInfo} etiqueta="Razón social" valor=${cliente.razonSocial} />`}
                ${cliente.nombreFantasia && html`<${CampoInfo} etiqueta="Nombre de fantasía" valor=${cliente.nombreFantasia} />`}
                <${CampoInfo} etiqueta="Documento" valor=${cliente.documento || cliente.ruc} />
                <${CampoInfo} etiqueta="Teléfono" valor=${cliente.telefono} />
                <${CampoInfo} etiqueta="Correo" valor=${cliente.email} />
                <${CampoInfo} etiqueta="Dirección" valor=${cliente.direccion} />
                <${CampoInfo} etiqueta="Ciudad / Zona" valor=${`${cliente.ciudad ?? ''} ${cliente.zona ? '/ ' + cliente.zona : ''}`} />
              </div>
            </div>
          `}

      <div class="card" style=${{ marginBottom: '16px' }}>
        <div class="card-titulo">Estado</div>
        <div class="flex gap-16">
          <div>
            <div class="texto-secundario" style=${{ marginBottom: '4px' }}>Estado comercial</div>
            <${EtiquetaEstadoCliente} estado=${cliente.estadoComercial} />
          </div>
        </div>
      </div>

      ${mostrarAlta && html`
        <div style=${{ marginBottom: '16px' }}>
          <${AltaServicioPPPoE}
            clienteId=${clienteId}
            clienteNombre=${cliente.nombre}
            usuarioId=${usuarioId}
            onCancelar=${() => setMostrarAlta(false)}
            onCompletado=${() => setMostrarAlta(false)}
          />
        </div>
      `}

      <div style=${{ marginBottom: '16px' }}>
        <${TablaCuentasCliente} clienteId=${clienteId} usuarioId=${usuarioId} rol=${rol} />
      </div>

      <${TarjetaServiciosAdicionales} clienteId=${clienteId} usuarioId=${usuarioId} />

      <${TarjetaReclamosCliente} clienteId=${clienteId} rol=${rol} />
      <${TarjetaPresupuestosCliente} clienteId=${clienteId} rol=${rol} />

      <div class="card">
        <div class="flex items-center justify-between" style=${{ marginBottom: '16px' }}>
          <div class="card-titulo" style=${{ margin: 0 }}>Servicios (${servicios.length})</div>
          <button class="btn btn-principal" onClick=${() => setMostrarAlta(true)}>
            <i class="fa-solid fa-plus"></i> Nuevo servicio PPPoE
          </button>
        </div>
        ${servicios.length === 0
          ? html`<p class="texto-secundario">Este cliente todavía no tiene servicios cargados.</p>`
          : servicios.map((s) => html`<${FilaServicio} key=${s.id} servicio=${s} usuarioId=${usuarioId} nombresPlanes=${nombresPlanes} />`)}
      </div>
    </div>
  `;
}

function useUltimaOrdenServicio(servicioId) {
  const [orden, setOrden] = useState(null);
  useEffect(() => {
    const unsub = db.collection('ordenes_mikrotik')
      .where('servicioId', '==', servicioId)
      .orderBy('fechaSolicitud', 'desc')
      .limit(1)
      .onSnapshot(
        (snap) => setOrden(snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() }),
        (err) => console.error(err)
      );
    return unsub;
  }, [servicioId]);
  return orden;
}

function EstadoOrdenServicio({ servicio, usuarioId }) {
  const orden = useUltimaOrdenServicio(servicio.id);
  const [reintentando, setReintentando] = useState(false);

  if (!orden) return null;

  if (['pendiente', 'validando', 'procesando'].includes(orden.estado)) {
    return html`<div class="texto-secundario" style=${{ color: 'var(--estado-proceso)' }}><i class="fa-solid fa-spinner fa-spin"></i> ${orden.tipo} en curso…</div>`;
  }

  if (orden.estado !== 'error') return null;

  const reintentar = async () => {
    setReintentando(true);
    try {
      // No se puede reescribir la orden fallida (las rules lo impiden
      // a propósito, solo el agente transiciona estados) — se crea
      // una orden nueva con los mismos datos.
      await db.collection('ordenes_mikrotik').add({
        tipo: orden.tipo,
        servicioId: orden.servicioId,
        clienteId: orden.clienteId,
        routerId: orden.routerId,
        parametros: orden.parametros,
        estado: 'pendiente',
        pasosCompletados: [],
        usuarioSolicitante: usuarioId,
        fechaSolicitud: firebase.firestore.FieldValue.serverTimestamp(),
        fechaEjecucion: null,
        resultado: null,
        error: null,
      });
    } catch (err) {
      console.error(err);
    } finally {
      setReintentando(false);
    }
  };

  return html`
    <div class="login-error" style=${{ marginTop: '6px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
      <span><strong>${orden.tipo} falló:</strong> ${orden.error ?? 'sin detalle'}</span>
      <button class="btn btn-secundario" style=${{ padding: '4px 10px', flexShrink: 0 }} onClick=${reintentar} disabled=${reintentando}>
        ${reintentando ? 'Reintentando…' : 'Reintentar'}
      </button>
    </div>
  `;
}

function useNombresPlanesYRouters() {
  const [planes, setPlanes] = useState({});
  const [routers, setRouters] = useState({});

  useEffect(() => {
    const unsubPlanes = db.collection('planes').onSnapshot((snap) => {
      const mapa = {};
      snap.docs.forEach((d) => { mapa[d.id] = d.data().nombre; });
      setPlanes(mapa);
    });
    const unsubRouters = db.collection('routers').onSnapshot((snap) => {
      const mapa = {};
      snap.docs.forEach((d) => { mapa[d.id] = d.data().nombre; });
      setRouters(mapa);
    });
    return () => { unsubPlanes(); unsubRouters(); };
  }, []);

  return { planes, routers };
}

function usePlanesActivos() {
  const [planes, setPlanes] = useState([]);
  useEffect(() => {
    const unsub = db.collection('planes').where('estado', '==', 'activo').onSnapshot((snap) => {
      setPlanes(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    });
    return unsub;
  }, []);
  return planes;
}

function useGruposCorteSimple() {
  const [grupos, setGrupos] = useState([]);
  useEffect(() => {
    const unsub = db.collection('grupos_corte').onSnapshot((snap) => setGrupos(snap.docs.map((d) => ({ id: d.id, ...d.data() }))));
    return unsub;
  }, []);
  return grupos;
}

function PanelPassword({ servicio, usuarioId }) {
  const [password, setPassword] = useState(undefined); // undefined = todavía sin pedir
  const [solicitando, setSolicitando] = useState(false);
  const [cambiando, setCambiando] = useState(false);
  const [confirmandoCambio, setConfirmandoCambio] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    const unsub = db.collection('servicios').doc(servicio.id).collection('secreto').doc('actual')
      .onSnapshot(
        (doc) => { if (doc.exists) setPassword(doc.data().password); },
        (err) => console.error(err)
      );
    return unsub;
  }, [servicio.id]);

  const crearOrden = (tipo) => db.collection('ordenes_mikrotik').add({
    tipo,
    servicioId: servicio.id,
    clienteId: servicio.clienteId,
    routerId: servicio.routerId,
    parametros: {},
    estado: 'pendiente',
    pasosCompletados: [],
    usuarioSolicitante: usuarioId,
    fechaSolicitud: firebase.firestore.FieldValue.serverTimestamp(),
    fechaEjecucion: null,
    resultado: null,
    error: null,
  });

  const pedir = async () => {
    setSolicitando(true);
    setError(null);
    setPassword(null); // "esperando..." mientras el agente responde
    try {
      await crearOrden('CONSULTAR_PASSWORD_PPPOE');
    } catch (err) {
      setError(err.code === 'permission-denied' ? 'Sin permiso para ver esta contraseña.' : 'No fue posible pedirla.');
      setPassword(undefined);
      console.error(err);
    } finally {
      setSolicitando(false);
    }
  };

  const cambiar = async () => {
    setCambiando(true);
    setError(null);
    try {
      await crearOrden('CAMBIAR_PASSWORD_PPPOE');
      setConfirmandoCambio(false);
      setPassword(null); // "esperando..." hasta que llegue la nueva
    } catch (err) {
      setError(err.code === 'permission-denied' ? 'Sin permiso para cambiar esta contraseña.' : 'No fue posible cambiarla.');
      console.error(err);
    } finally {
      setCambiando(false);
    }
  };

  return html`
    <div class="card" style=${{ marginTop: '10px' }}>
      <p class="texto-secundario" style=${{ marginTop: 0, marginBottom: '10px' }}>
        Queda registrado quién consulta esta contraseña. Solo la ven roles técnicos.
      </p>

      ${error && html`<div class="login-error">${error}</div>`}

      ${password === undefined
        ? html`<button class="btn btn-secundario" onClick=${pedir} disabled=${solicitando}>${solicitando ? 'Pidiendo…' : 'Ver contraseña'}</button>`
        : password === null
        ? html`<p class="texto-secundario"><i class="fa-solid fa-spinner fa-spin"></i> Esperando al agente…</p>`
        : html`<div class="mono" style=${{ fontSize: '1.1em', padding: '8px 12px', background: 'var(--color-fondo)', borderRadius: 'var(--radio-borde)', display: 'inline-block' }}>${password}</div>`}

      <div style=${{ marginTop: '12px' }}>
        ${confirmandoCambio
          ? html`
              <div class="login-error" style=${{ background: 'rgba(217,119,6,0.08)', borderColor: 'rgba(217,119,6,0.25)', color: 'var(--estado-pendiente)' }}>
                Esto genera una contraseña nueva en el router y corta la sesión activa si había una — el cliente va a necesitar reconfigurar su equipo con la nueva.
                <div class="flex justify-between" style=${{ marginTop: '8px' }}>
                  <button class="btn btn-secundario" onClick=${() => setConfirmandoCambio(false)} disabled=${cambiando}>Cancelar</button>
                  <button class="btn btn-peligro" onClick=${cambiar} disabled=${cambiando}>${cambiando ? 'Cambiando…' : 'Sí, cambiar'}</button>
                </div>
              </div>
            `
          : html`<button class="btn btn-secundario" onClick=${() => setConfirmandoCambio(true)}>Generar contraseña nueva</button>`}
      </div>
    </div>
  `;
}

function FilaServicio({ servicio: s, usuarioId, nombresPlanes }) {
  const [editando, setEditando] = useState(false);
  const [planId, setPlanId] = useState(s.planId);
  const [usuarioPPPoE, setUsuarioPPPoE] = useState(s.usuarioPPPoE ?? '');
  const [onuSerial, setOnuSerial] = useState(s.onuSerial ?? '');
  const [grupoCorteId, setGrupoCorteId] = useState(s.grupoCorteId ?? '');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState(null);
  const [confirmandoBaja, setConfirmandoBaja] = useState(false);
  const [dandoBaja, setDandoBaja] = useState(false);
  const [cambiandoIP, setCambiandoIP] = useState(false);
  const [ipNueva, setIpNueva] = useState('');
  const [enviandoIP, setEnviandoIP] = useState(false);
  const [mostrandoPassword, setMostrandoPassword] = useState(false);
  const planesActivos = usePlanesActivos();
  const gruposCorte = useGruposCorteSimple();

  const planDesconocido = !nombresPlanes[s.planId];

  const cambiarIP = async () => {
    if (!ipNueva) { setError('Elegí una IP de la lista.'); return; }
    setEnviandoIP(true);
    setError(null);
    try {
      await reservarIP(ipNueva, { servicioId: s.id, clienteId: s.clienteId, usuarioId });

      await db.collection('ordenes_mikrotik').add({
        tipo: 'MODIFICAR_PPPOE',
        servicioId: s.id,
        clienteId: s.clienteId,
        routerId: s.routerId,
        parametros: { ipNueva },
        estado: 'pendiente',
        pasosCompletados: [],
        usuarioSolicitante: usuarioId,
        fechaSolicitud: firebase.firestore.FieldValue.serverTimestamp(),
        fechaEjecucion: null,
        resultado: null,
        error: null,
      });
      setCambiandoIP(false);
      setIpNueva('');
    } catch (err) {
      setError(
        err.message === 'IP_NO_DISPONIBLE'
          ? 'Esa IP fue tomada por otro operador justo ahora. Elegí otra.'
          : err.code === 'permission-denied'
          ? 'Sin permiso para esta acción.'
          : 'No fue posible cambiar la IP.'
      );
      console.error(err);
    } finally {
      setEnviandoIP(false);
    }
  };

  const darDeBaja = async () => {
    setDandoBaja(true);
    setError(null);
    try {
      await db.collection('ordenes_mikrotik').add({
        tipo: 'DAR_DE_BAJA',
        servicioId: s.id,
        clienteId: s.clienteId,
        routerId: s.routerId,
        parametros: {},
        estado: 'pendiente',
        pasosCompletados: [],
        usuarioSolicitante: usuarioId,
        fechaSolicitud: firebase.firestore.FieldValue.serverTimestamp(),
        fechaEjecucion: null,
        resultado: null,
        error: null,
      });
      setConfirmandoBaja(false);
    } catch (err) {
      setError(err.code === 'permission-denied' ? 'Sin permiso para dar de baja este servicio.' : 'No fue posible dar de baja el servicio.');
      console.error(err);
    } finally {
      setDandoBaja(false);
    }
  };

  const guardar = async () => {
    setGuardando(true);
    setError(null);
    try {
      const cambioDePlan = planId !== s.planId;

      if (cambioDePlan) {
        // Verifica antes de encolar: si el plan elegido no tiene
        // configuración técnica para este router, avisa de una sin
        // generar una orden condenada a fallar.
        const configDoc = await db.collection('planes').doc(planId).collection('configuracionPorRouter').doc(s.routerId).get();
        if (!configDoc.exists) {
          setError('El plan elegido no tiene configuración técnica cargada para este router. Configuralo primero en Planes → (el router) → Configurar.');
          setGuardando(false);
          return;
        }

        await db.collection('ordenes_mikrotik').add({
          tipo: 'CAMBIAR_PLAN',
          servicioId: s.id,
          clienteId: s.clienteId,
          routerId: s.routerId,
          parametros: { planId },
          estado: 'pendiente',
          pasosCompletados: [],
          usuarioSolicitante: usuarioId,
          fechaSolicitud: firebase.firestore.FieldValue.serverTimestamp(),
          fechaEjecucion: null,
          resultado: null,
          error: null,
        });
      }

      // El usuario PPPoE y el grupo de corte se corrigen directo en el
      // sistema — no requieren tocar el router.
      const cambiosDirectos = {};
      if (usuarioPPPoE.trim() !== (s.usuarioPPPoE ?? '')) cambiosDirectos.usuarioPPPoE = usuarioPPPoE.trim();
      if (grupoCorteId !== (s.grupoCorteId ?? '')) cambiosDirectos.grupoCorteId = grupoCorteId || null;
      if (onuSerial.trim() !== (s.onuSerial ?? '')) cambiosDirectos.onuSerial = onuSerial.trim() || null;

      if (Object.keys(cambiosDirectos).length > 0) {
        await db.collection('servicios').doc(s.id).update({
          ...cambiosDirectos,
          ultimaModificacion: { usuarioId, fecha: firebase.firestore.FieldValue.serverTimestamp() },
        });
      }

      setEditando(false);
    } catch (err) {
      setError(err.code === 'permission-denied' ? 'Sin permiso para editar este servicio.' : 'No fue posible guardar los cambios.');
      console.error(err);
    } finally {
      setGuardando(false);
    }
  };

  return html`
    <div style=${{ padding: '10px 0', borderBottom: '1px solid var(--color-borde)' }}>
      <div class="flex items-center justify-between">
        <div>
          <div style=${{ fontWeight: 500 }}>
            ${s.tipoConexion?.toUpperCase()} — ${nombresPlanes[s.planId] ?? s.planId}
            ${planDesconocido && html`<span class="texto-secundario"> (plan no encontrado — puede haber sido borrado)</span>`}
          </div>
          <div class="texto-secundario mono">${s.ipAsignadaId ?? 'sin IP asignada'}${s.onuSerial ? ` · ONU ${s.onuSerial}` : ''}</div>
        </div>
        <div class="flex items-center gap-8">
          <span class="etiqueta-estado etiqueta-info">${s.estadoTecnico}</span>
          ${s.estadoTecnico !== 'baja' && html`
            <button class="btn btn-secundario" style=${{ padding: '4px 10px' }} onClick=${() => setEditando(!editando)}>
              ${editando ? 'Cerrar' : 'Editar'}
            </button>
            <button class="btn btn-secundario" style=${{ padding: '4px 10px' }} onClick=${() => setCambiandoIP(!cambiandoIP)}>
              ${cambiandoIP ? 'Cerrar' : 'Cambiar IP'}
            </button>
            <button class="btn btn-secundario" style=${{ padding: '4px 10px' }} onClick=${() => setMostrandoPassword(!mostrandoPassword)}>
              ${mostrandoPassword ? 'Cerrar' : 'Contraseña PPPoE'}
            </button>
            <button class="btn btn-peligro" style=${{ padding: '4px 10px' }} onClick=${() => setConfirmandoBaja(true)}>
              Dar de baja
            </button>
          `}
        </div>
      </div>

      ${cambiandoIP && html`
        <div class="card" style=${{ marginTop: '10px' }}>
          <p class="texto-secundario" style=${{ marginTop: 0 }}>
            IP actual: <span class="mono">${s.ipAsignadaId ?? '—'}</span>. Elegí la nueva — el agente actualiza el router y libera la IP vieja automáticamente al confirmar.
          </p>
          ${error && html`<div class="login-error">${error}</div>`}
          <${SelectorIP} routerId=${s.routerId} onSeleccionar=${setIpNueva} />
          <div class="flex justify-between" style=${{ marginTop: '12px' }}>
            <button class="btn btn-secundario" onClick=${() => setCambiandoIP(false)} disabled=${enviandoIP}>Cancelar</button>
            <button class="btn btn-principal" onClick=${cambiarIP} disabled=${enviandoIP || !ipNueva}>${enviandoIP ? 'Aplicando…' : 'Confirmar cambio de IP'}</button>
          </div>
        </div>
      `}

      ${mostrandoPassword && html`<${PanelPassword} servicio=${s} usuarioId=${usuarioId} />`}

      ${confirmandoBaja && html`
        <div class="card" style=${{ marginTop: '10px', borderColor: 'var(--estado-suspendido)', background: 'rgba(220,38,38,0.05)' }}>
          ${error && html`<div class="login-error" style=${{ marginBottom: '10px' }}>${error}</div>`}
          <p style=${{ margin: '0 0 12px' }}>
            <strong>¿Dar de baja este servicio?</strong> Se va a borrar el PPP Secret del router, liberar la IP <span class="mono">${s.ipAsignadaId ?? '—'}</span>, y no se puede deshacer con un clic — habría que crear el servicio de nuevo desde cero.
          </p>
          <div class="flex justify-between">
            <button class="btn btn-secundario" onClick=${() => setConfirmandoBaja(false)} disabled=${dandoBaja}>Cancelar</button>
            <button class="btn btn-peligro" onClick=${darDeBaja} disabled=${dandoBaja}>${dandoBaja ? 'Enviando…' : 'Sí, dar de baja'}</button>
          </div>
        </div>
      `}

      ${editando && html`
        <div style=${{ marginTop: '10px', paddingTop: '10px', borderTop: '1px solid var(--color-borde)' }}>
          <div class="login-error" style=${{ background: 'rgba(37,99,235,0.06)', borderColor: 'rgba(37,99,235,0.25)', color: 'var(--estado-proceso)', marginBottom: '10px' }}>
            Cambiar el plan genera una orden real al agente: actualiza el perfil PPP en el router y reconecta la sesión si estaba activa. El plan elegido necesita tener configuración técnica cargada para este router (Planes → Configurar). El usuario PPPoE, en cambio, solo se corrige en el sistema.
          </div>
          ${error && html`<div class="login-error" style=${{ marginBottom: '10px' }}>${error}</div>`}
          <div class="flex gap-16" style=${{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div class="campo" style=${{ flex: '1 1 200px', marginBottom: 0 }}>
              <label>Plan</label>
              <select value=${planId} onChange=${(e) => setPlanId(e.target.value)}>
                ${!nombresPlanes[planId] && html`<option value=${planId}>${planId} (no encontrado)</option>`}
                ${planesActivos.map((p) => html`<option key=${p.id} value=${p.id}>${p.nombre}</option>`)}
              </select>
            </div>
            <div class="campo" style=${{ flex: '1 1 200px', marginBottom: 0 }}>
              <label>Usuario PPPoE</label>
              <input type="text" value=${usuarioPPPoE} onInput=${(e) => setUsuarioPPPoE(e.target.value)} />
            </div>
            <div class="campo" style=${{ flex: '1 1 180px', marginBottom: 0 }}>
              <label>Grupo de corte</label>
              <select value=${grupoCorteId} onChange=${(e) => setGrupoCorteId(e.target.value)}>
                <option value="">Sin asignar</option>
                ${gruposCorte.map((g) => html`<option key=${g.id} value=${g.id}>${g.nombre}</option>`)}
              </select>
            </div>
            <div class="campo" style=${{ flex: '1 1 160px', marginBottom: 0 }}>
              <label>S/N ONU</label>
              <input type="text" value=${onuSerial} onInput=${(e) => setOnuSerial(e.target.value)} class="mono" />
            </div>
            <button class="btn btn-principal" onClick=${guardar} disabled=${guardando}>${guardando ? 'Guardando…' : 'Guardar'}</button>
          </div>
        </div>
      `}

      <${EstadoOrdenServicio} servicio=${s} usuarioId=${usuarioId} />
    </div>
  `;
}

function CampoInfo({ etiqueta, valor }) {
  return html`
    <div style=${{ minWidth: '160px' }}>
      <div class="texto-secundario" style=${{ marginBottom: '2px' }}>${etiqueta}</div>
      <div>${valor || '—'}</div>
    </div>
  `;
}

// ---------------------------------------------------------------------
// Contenedor del módulo: alterna entre tabla y ficha
// ---------------------------------------------------------------------

function ModuloClientes({ usuarioId, rol, clienteInicial }) {
  const [clienteSeleccionado, setClienteSeleccionado] = useState(clienteInicial ?? null);

  useEffect(() => {
    if (clienteInicial) setClienteSeleccionado(clienteInicial);
  }, [clienteInicial]);

  if (clienteSeleccionado) {
    return html`<${FichaCliente} clienteId=${clienteSeleccionado} volver=${() => setClienteSeleccionado(null)} usuarioId=${usuarioId} rol=${rol} />`;
  }

  return html`<${TablaClientes} onSeleccionar=${setClienteSeleccionado} usuarioId=${usuarioId} />`;
}
