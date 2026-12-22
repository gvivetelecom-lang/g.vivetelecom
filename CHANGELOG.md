# CHANGELOG — Sistema Integral de Gestión de Clientes y Red MikroTik (Vive Telecom)

## v1.54

Solo repositorio público; sin cambios en reglas ni servidor.

- **Presupuestos: al guardar una revisión (R2, R3…), la versión anterior pasa a Anulado** si estaba Enviada o Aprobada, en la misma operación. Queda en su historial con el motivo "Reemplazado por la revisión …" y tu usuario. Si estaba Rechazada o Anulada no se toca.
- El editor de la revisión avisa antes de guardar que la versión anterior pasará a Anulado.
- Un presupuesto **Cobrado** ya no admite revisión (hay un cobro registrado).
- Solo la última versión puede revisarse (antes se podía crear una R3 a partir de la R1 aunque existiera la R2).

## v1.53

Solo repositorio público; sin cambios en reglas ni servidor.

- El PDF "Detalle de servicios técnicos" ahora sale en **A4 apaisado**.
- **Reclamos: filtro por rango de fechas** (Creado desde / Creado hasta) junto a Buscar, Estado y Prioridad, con botón "Quitar fechas".

## v1.52

⚠️ **Requiere desplegar `firestore.rules`** (colección nueva `tarifas` y protección de los datos de cobro del reclamo). Sin cambios en el servidor interno.

- **Tarifario de servicios técnicos** (botón "Tarifario" en Reclamos, solo superadmin): código, descripción y precio por servicio. Se pueden agregar, editar, cambiar precios y desactivar (nunca borrar). Cada cambio de precio queda en un historial. Un botón carga las 9 tarifas de la planilla actual (VT-TI-001 a 009).
- **Cobro por reclamo** (solo superadmin, también en reclamos resueltos o cerrados): se eligen uno o varios servicios del tarifario; el reclamo guarda una copia del precio del momento, por lo que cambiar el tarifario no altera lo ya cargado. Opción "Sin cargo" con motivo obligatorio. Los importes IVA incluido, en guaraníes, sin horas.
- **Informe de cobros** (botón "Cobros" en Reclamos): filtros por fechas, razón social, cobro (con cargo / sin cargo / sin definir), estado y búsqueda; totales; **exportar a Excel** (hoja de detalle + resumen por razón social) y **PDF para entregar al cliente** (logo, período, detalle de servicios y total).
- Reglas: solo el superadmin puede escribir `cargos`, `totalCobro`, `sinCargo` y `motivoSinCargo` en un reclamo, y leer/editar `tarifas`.

## v1.51

⚠️ Solo toca el lado público (repositorio-github-publico). No hay cambios en el servidor interno ni en `firestore.rules`.

- **Reclamos: columna "Razón social"** en el listado, entre Cliente y Prioridad (Nº, Asunto, Cliente, Razón social, Prioridad, Estado, Asignado, Creado). Si el cliente no tiene razón social se muestra "—".
- El buscador de Reclamos ahora también encuentra por razón social, y el detalle del reclamo la muestra debajo del nombre del cliente.

## v1.50

⚠️ Solo toca el lado público (repositorio-github-publico). No hay cambios en el servidor interno ni en `firestore.rules`.

- **Reclamos: editar Asunto y Descripción.** En el detalle de un reclamo hay un botón **Editar**, visible mientras el reclamo está en Abierto, Asignado, En proceso o En espera. No aparece en Resuelto, Cerrado ni Cancelado. El asunto no puede quedar vacío. Cada edición queda en el historial de seguimiento ("Asunto cambiado de «…» a «…»", "Descripción modificada") con quién y cuándo. El número, el cliente y el estado no cambian. Disponible para los mismos roles que gestionan reclamos (el auditor no).

## v1.49

⚠️ Solo toca el lado público (repositorio-github-publico) más **`firestore.rules`, que hay que redesplegar en Firebase** (`firebase deploy --only firestore:rules`). No hay cambios en el servidor interno ni hace falta reiniciar PM2. Sin las reglas nuevas el módulo muestra "Sin permiso".

- **Nuevo módulo "Presupuestos"** (menú lateral; visible solo para superadmin y comercial, también en las reglas, porque incluye costos y márgenes).
  - **Armado:** cada línea tiene descripción, cantidad, unidad, proveedor (texto), **costo**, **margen %**, **precio de venta** e **IVA** (10 %, 5 % o exenta, elegido línea por línea). El precio se calcula como costo + margen sobre el costo; también se puede escribir el precio y el margen se calcula. Hay un margen general que se aplica a todas las líneas y se ajusta línea por línea. Moneda del presupuesto: dólares o guaraníes. El IVA se suma sobre el precio de cada línea. Muestra en pantalla el costo y la ganancia (internos).
  - **Para quién:** un cliente ya cargado o un **prospecto** (nombre, RUC, teléfono, correo, dirección), más el campo **"Persona que solicitó el presupuesto"** (y su contacto) para saber quién lo pidió dentro de una persona jurídica.
  - **Condiciones libres por presupuesto:** fecha de emisión, validez en días, forma de pago, plazo de entrega y observaciones.
  - **Numeración:** `PRE-2026-0001`, correlativa por año. Una **nueva revisión** de un presupuesto ya enviado crea un borrador nuevo con el sufijo `-R2`, `-R3`…
  - **Estados con historial:** Borrador → Enviado → Aprobado → **Cobrado**, o Rechazado / Anulado. Cada cambio queda en un historial que no se puede editar (quién, cuándo, estado anterior y nuevo, motivo). El motivo es obligatorio al rechazar o anular y opcional en los demás. Al pasar a **Cobrado** se registra forma de cobro (efectivo o transferencia), número de transferencia (obligatorio si es transferencia), monto y fecha.
  - **Bloqueo:** un presupuesto enviado ya no se puede editar (ni en pantalla ni en las reglas); para cambiarlo se crea una revisión.
  - **PDF** (botón "Descargar PDF"): logo, número, fecha, validez, datos del destinatario y "a la atención de", tabla de productos, subtotal, IVA 5 % / 10 % y total, condiciones, y la firma de **quien está logueado** (nombre y correo). Nunca incluye costo, margen ni proveedor. Los borradores y los anulados llevan marca de agua.
  - **Listado:** tarjetas (borradores, enviados sin respuesta, vencidos, aprobados por cobrar con su monto, cobrados), filtro por estado y búsqueda por número, cliente, persona que solicitó o firmante. Un presupuesto Enviado con la validez pasada se marca como **vencido** (es un aviso, no un estado).
  - **Ficha del cliente:** nueva tarjeta "Presupuestos" con su historial y botón "Nuevo presupuesto".
- **Reglas de Firestore:** colecciones `presupuestos` (con `historial`) y contadores `presupuestos_AAAA`.
- Corrección menor: se eliminaron avisos de React por listas sin clave en los buscadores de cliente.

## v1.48

⚠️ Solo toca el lado público. No hay cambios en el servidor interno ni en `firestore.rules`. No hace falta crear ningún índice en Firebase.

- **Fix: la lista de Clientes mostraba "No fue posible cargar la lista de clientes" al filtrar por estado** (Activos, Pendientes, Suspendidos, Dados de baja). La consulta combinaba filtro por estado con orden por nombre, lo que obliga a crear un índice compuesto en Firebase. Ahora, con un filtro de estado, se traen los clientes de ese estado y se ordenan por nombre en el navegador; sin filtro todo sigue igual. El paginado ("Cargar más"), el total y la búsqueda funcionan también con el filtro de estado.
- **Mismo arreglo en "Operaciones por lote"** (suspender / rehabilitar), que usaba la misma consulta. Además la lista sube de 200 a 1000 clientes.

## v1.47

⚠️ Solo toca el lado público (repositorio-github-publico). No hay cambios en el servidor interno ni en `firestore.rules`. Hay un archivo nuevo: `logo-vive.png`.

- **Imprimir la orden de atención de un reclamo.** En el detalle del reclamo hay un botón "Imprimir orden" que abre una hoja A4 lista para imprimir o guardar como PDF, con el logo de Vive, el número del reclamo, prioridad, plazo, categoría, descripción, datos del cliente (nombre, documento, teléfono, dirección, ciudad y zona), servicio afectado (plan, usuario PPPoE, IP y S/N de ONU; si el reclamo es general, todos los servicios del cliente), notas previas y un espacio para que el técnico complete diagnóstico, materiales, horas de llegada y salida, si quedó resuelto y las firmas del técnico y del cliente. No se imprime la contraseña PPPoE.
- Fix: en el formulario de reclamo, el desplegable de servicio afectado no mostraba el usuario PPPoE.

## v1.46

⚠️ Solo toca el lado público (repositorio-github-publico). **No hay cambios en el servidor interno ni hace falta reiniciar PM2.** Hay que desplegar `firestore.rules` en Firebase (`firebase deploy --only firestore:rules`); no es parte del servidor, es la configuración de permisos de Firestore, y sin ella el módulo muestra "Sin permiso".

- **Nuevo módulo "Reclamos"** (menú lateral): gestión de tickets con seguimiento hasta su finalización.
  - **Alta** con número correlativo (`REC-000001`…), cliente (buscador por nombre, razón social, código, documento o RUC), servicio afectado (opcional), categoría, prioridad, canal, asunto y descripción. También se crea desde la ficha del cliente.
  - **Plazo de atención** según prioridad (urgente 4 h, alta 24 h, media 48 h, baja 72 h) con **semáforo**: verde (en plazo), amarillo (queda menos del 25 % del tiempo), rojo (vencido). Tarjetas y filtros "Por vencer" y "Plazo vencido".
  - **Reprogramar plazo**: nueva fecha y hora con motivo obligatorio; queda en el historial.
  - **Estados:** Abierto → Asignado → En proceso ⇄ En espera → Resuelto → Cerrado (o Cancelado). Un reclamo resuelto puede reabrirse. Resolver exige describir la solución; cancelar exige el motivo.
  - **Lista de técnicos** (botón "Técnicos", para superadmin y admin_red): alta, activar/desactivar, correo opcional del usuario del técnico. Los reclamos se asignan eligiendo de un desplegable y se pueden **reasignar** a otro técnico mientras estén abiertos ("Reasignado de A a B" queda en el historial). "Asignados a mí" y "Asignármelo" funcionan por el correo cargado en el técnico.
  - **Seguimiento:** historial inmutable de notas, asignaciones, cambios de estado y reprogramaciones (quién y cuándo).
  - **Ficha del cliente:** nueva tarjeta "Reclamos".
- **Permisos:** crean y gestionan reclamos superadmin, admin_red, operador, comercial y soporte_tecnico; el auditor solo consulta. Los reclamos no se borran (se cancelan).
- **Reglas de Firestore:** colecciones nuevas `reclamos` (con `seguimientos`), `tecnicos` y `contadores`.

## v1.45

⚠️ Solo toca el lado público. No hay cambios en el servidor interno ni en `firestore.rules`.

- **Fix: la tabla de Clientes mostraba solo 50 clientes.** Ahora muestra "Mostrando X de Y clientes" (Y es el total real) y un botón **Cargar más** que agrega 50 por vez.
- **El buscador ahora busca en todos los clientes**, no solo en los 50 visibles, y además encuentra por **RUC**.
- Al cambiar el filtro de estado la lista vuelve a los primeros 50.

## v1.44

⚠️ Solo toca el lado público. No hay cambios en el servidor interno ni en `firestore.rules`.

- **Razón social y nombre de fantasía siempre visibles** en el alta y en "Editar datos", tanto para persona física como jurídica. La razón social sigue siendo **obligatoria solo para persona jurídica**. Antes, al marcar persona física esos campos se ocultaban y se borraban al guardar; ahora nunca se borran solos.

## v1.43

⚠️ Solo toca el lado público. No hay cambios en el servidor interno ni en `firestore.rules`.

- **Persona física / persona jurídica.** El alta y la edición de clientes tienen ahora un selector "Tipo de persona". Si es **jurídica**, la **razón social es obligatoria** y se puede cargar el nombre de fantasía (opcional). Si es **física**, la razón social y la fantasía quedan vacías. Antes la razón social solo aparecía al elegir tipo de cliente "Corporativo".
- La tabla de Clientes tiene una nueva columna **Razón social**, y el buscador también encuentra por razón social y nombre de fantasía.
- La ficha muestra el tipo de persona. Los clientes cargados antes de este cambio se interpretan como jurídicos si tienen razón social o son de tipo "Corporativo", y como físicos en los demás casos; el dato se guarda la próxima vez que se editen.

## v1.42

⚠️ Solo toca el servidor interno (carpeta `servidor-interno-NO-subir-a-github-publico/`). No hay cambios en el repositorio público ni en `firestore.rules`.

- **Fix: el agente MikroTik quedaba "sordo" después de un corte de internet.** Cuando Firestore agotaba los reintentos de conexión, el listener que recibe las órdenes moría para siempre pero el proceso seguía `online` en PM2, así que las órdenes (ej: crear cliente PPPoE) quedaban en "en curso…" indefinidamente. Ahora, si un listener cae, el proceso se cierra y PM2 lo reinicia solo, volviendo a suscribirse y tomando las órdenes pendientes. Mismo arreglo en `roleSync`, `auditoriaWriter`, `actualizarSaldos` y `generarCuentas`.

## v1.41

⚠️ Solo toca el lado público. No hay cambios en el servidor interno ni en `firestore.rules`.

- **Editar datos del cliente.** En la ficha del cliente hay un nuevo botón "Editar datos" que abre un formulario con nombre, documento, RUC, tipo de cliente, razón social / nombre de fantasía (solo si es corporativo), teléfono, correo, dirección, ciudad, zona y observaciones. Solo se guardan los campos que cambiaron, y queda registrado quién y cuándo hizo la modificación (el módulo de auditoría la registra como cualquier otro cambio).
- Visible para superadmin, admin_red y operador (los roles que las reglas ya autorizan a modificar clientes). El código del cliente no se edita.

## v1.40

⚠️ Solo toca el lado público. No hay cambios en el servidor interno.

- **Fix: "Monto pendiente de cobro" en el Panel principal mezclaba monedas.** Sumaba el saldo de todas las cuentas pendientes/parciales/vencidas sin distinguir moneda, y lo mostraba siempre formateado en guaraníes — así que una cuenta en USD aparecía sumada como si fueran guaraníes. Ahora se agrupa por moneda: si todo el saldo pendiente está en una sola moneda, se muestra un número con su símbolo correcto (Gs. o US$); si hay saldo pendiente en más de una moneda, se muestran ambos montos apilados en la misma tarjeta.

## v1.39

⚠️ Solo toca el lado público. No hay cambios en el servidor interno ni en `firestore.rules` (la regla que permite este cambio ya existía desde antes, simplemente no había botón en la interfaz para usarla).

- **Exonerar una cuenta**: en la ficha del cliente, tabla de Cuentas, las cuentas en estado pendiente/parcial/vencida ahora tienen un botón "Exonerar". Pide un motivo obligatorio y, al confirmar, cambia el estado de la cuenta a "Exonerada" y guarda quién y cuándo la exoneró (y el motivo) en las observaciones de la cuenta.
- Solo visible para roles **comercial** y **superadmin** (mismo criterio que ya aplicaba en las reglas para quién puede tocar el estado de una cuenta).
- Bump de versión a v1.39.

## v1.38

⚠️ Solo toca el lado público (repositorio-github-publico). No hay cambios en el servidor interno — no hace falta redesplegar reglas ni reiniciar el agente.

- **Reporte de Cuentas exportable a Excel o PDF.** En el módulo global "Cuentas" (menú lateral, no la vista dentro de la ficha del cliente):
  - Nuevo filtro de **período** (selector mes/año) para acotar el reporte al mes que se quiere facturar/cerrar, combinable con el filtro de estado ya existente.
  - Botón **Excel**: genera un `.xlsx` con una fila por cuenta (cliente, período, detalle de servicios, moneda, total, pagado, saldo, vencimiento, corte, estado), usando SheetJS — se arma enteramente en el navegador, sin pasar por el servidor interno.
  - Botón **PDF**: genera un PDF con el mismo detalle en una tabla, con encabezado, fecha de generación y cantidad de cuentas, usando jsPDF + autotable.
  - Cuando se filtra por período, el límite de cuentas cargadas sube de 100 a 500 (para no cortar un mes con muchos clientes); si se llega a ese límite se muestra un aviso.
- Bump de versión a v1.38 (sidebar, login, cache-busting de todos los scripts).

## v1.37

⚠️ Este ZIP toca los dos lados — hay que reemplazar `firestore.rules` y `agenteMikrotik.js` en el servidor interno, redesplegar las reglas (`firebase deploy --only firestore:rules`) y reiniciar el agente en PM2.

- **S/N de la ONU**: nuevo campo opcional en el alta de servicio y en la edición de un servicio existente. Se muestra junto a la IP asignada en la ficha del cliente.
- **Ver / rotar contraseña PPPoE** desde la ficha del cliente, dentro de cada servicio:
  - "Ver contraseña": dispara una orden al agente (`CONSULTAR_PASSWORD_PPPOE`), que expone la contraseña guardada localmente en el servidor interno vía una subcolección temporal y auditada (`servicios/{id}/secreto/actual`), legible solo por roles técnicos (superadmin, admin_red, operador, soporte_tecnico) — nunca comercial ni auditor.
  - "Generar contraseña nueva" (`CAMBIAR_PASSWORD_PPPOE`): rota la contraseña en el router, desconecta la sesión activa si la hubiera, y guarda la nueva contraseña localmente.
  - Nuevas reglas de Firestore para la subcolección `secreto` (lectura restringida, escritura siempre `false` — solo la escribe el agente vía Admin SDK).

## Versiones anteriores

El historial detallado de v1.0 a v1.36 quedó en versiones previas de este archivo. En resumen, hasta acá el sistema cubre: alta y gestión de clientes (incl. razón social / nombre de fantasía), servicios PPPoE / IP directa / DHCP, planes con configuración por router, inventario de IP con reserva atómica, routers y monitoreo, suspensión/rehabilitación individual y por lote, cuentas y pagos multi-línea (internet + servicios adicionales no relacionados a internet como cableado o cámaras), facturación mensual automática configurable, grupos de corte, usuarios y roles con reseteo de contraseña, auditoría, y alertas de errores de órdenes MikroTik.
