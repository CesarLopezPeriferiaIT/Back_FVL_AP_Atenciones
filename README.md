# Back_FVL_AP_Atenciones

Backend de visitas, persistencia protegida y sincronización para Atención al Parto. Conserva `GET /ap/session` y se integra aditivamente con `Back_FVL_Login`, sin cambiar el flujo existente de registro o login.

## Estado de esta entrega

La configuración opcional de integración habilita la fachada de identidad y el esquema SQL ejecutable. Consulta el [runbook por ambiente](../aidlc-docs/construction/build-and-test/ap-integracion-backend.md). Las instrucciones de diagnóstico de este README corresponden al arranque sin esos insumos.

La implementación incluye los endpoints U-04, control de versión, idempotencia transaccional SQL Server, consulta paginada de visitas activas y recuperación de snapshots opacos. Los adaptadores de SQL e identidad mTLS se ejecutaron en la composición E2E local con Login y SQL Server. La readiness y las rutas de negocio fallan cerradas cuando la configuración o una dependencia está ausente; el pase local no homologa contratos, credenciales ni infraestructura de `dev`.

No se conecta al SQL de LOGIN, no comparte secretos JWT y no interpreta ni descifra contenido clínico. Los tests locales usan proveedores y registros de prueba no clínicos; esos dobles no se cargan en runtime.

## Desarrollo local

Requisitos: Node.js `>=24 <25` y npm compatible.

```powershell
npm ci
npm run build
npm start
```

El servidor escucha en `AP_PORT` (predeterminado `3000`). `/health/live` confirma que el proceso está activo. `/health/ready` permanece en `503 NOT_READY` hasta que haya identidad institucional, clave de cursor y SQL con el esquema homologado. Sin esas integraciones, las rutas de negocio no aceptan ni confirman operaciones.

`npm run typecheck`, `npm run validate:openapi` y `npm run test:coverage` son comandos de verificación. La suite local registra 42/42 pruebas, 92,43 % de líneas y 90,40 % de ramas. La ejecución E2E Docker valida el camino SQL y la idempotencia con fixtures técnicos. Estos resultados no acreditan una conexión al SQL Server institucional.

## Configuración

`.env.example` enumera nombres de variables, pero no contiene credenciales. El proceso no carga automáticamente ese archivo: inyectar configuración mediante el mecanismo aprobado de cada ambiente.

| Variable | Uso |
| --- | --- |
| `AP_PORT` | Puerto HTTP del proceso. |
| `AP_IDENTITY_TIMEOUT_MS` | Límite de espera del proveedor U-01. |
| `AP_IDENTITY_MTLS_CERT_PATH`, `AP_IDENTITY_MTLS_KEY_PATH`, `AP_IDENTITY_MTLS_CA_PATH` | Certificado de cliente, llave y CA de la fachada de identidad, como archivos montados. Donde el runtime solo entrega variables (archivos de entorno de ECS), usar en su lugar `AP_IDENTITY_MTLS_CERT_PEM_BASE64`, `AP_IDENTITY_MTLS_KEY_PEM_BASE64` y `AP_IDENTITY_MTLS_CA_PEM_BASE64`: el PEM en base64 de una sola línea. Por cada pieza, ruta o PEM, no ambos. |
| `AP_OFFLINE_SIGNING_KEY_PEM_BASE64` o `AP_OFFLINE_SIGNING_KEY_PATH` | Llave privada Ed25519 que firma el permiso de trabajo sin conexión: PEM en base64 de una línea o archivo montado, no ambos. Distinta por ambiente. |
| `AP_OFFLINE_SIGNING_KEY_ID`, `AP_OFFLINE_ENVIRONMENT` | Identificador de la llave y ambiente (`dev`, `qas` o `prd`); deben coincidir con los de la app. |
| `AP_OFFLINE_TTL_HOURS` | Vigencia del permiso, de 1 a 24 horas (24 por defecto). Sin ninguna variable `AP_OFFLINE_*`, no se emite el permiso y la app solo trabaja con conexión. |
| `AP_MAX_OPERATION_BYTES` | Límite técnico de solicitud JSON. `1048576` es provisional y debe homologarse bajo D-08. |
| `AP_ACTIVE_VISITS_PAGE_SIZE` | Tamaño de página. `50` es provisional y debe homologarse bajo D-08. |
| `AP_CURSOR_KEY_BASE64` | Clave AES-256-GCM codificada en Base64 para cifrar/bindear cursores; suministrar desde el gestor institucional, distinta por ambiente y nunca versionada. |
| `AP_SQL_SERVER`, `AP_SQL_PORT`, `AP_SQL_DATABASE` | Destino SQL privado aprobado para U-04. `AP_SQL_DATABASE` es `BD_CONTROL_PRENATAL` en todos los ambientes: LOGIN y AP comparten la base, cada uno con su usuario SQL. El puerto debe definirse institucionalmente. |
| `AP_SQL_USER`, `AP_SQL_PASSWORD` | Identidad SQL de mínimo privilegio, entregada desde custodia institucional. No usar credenciales de LOGIN. |
| `AP_SQL_ENCRYPT`, `AP_SQL_TRUST_SERVER_CERTIFICATE` | Transporte cifrado; la confianza de certificados debe seguir la política institucional. El ejemplo exige cifrado y no confía en certificados arbitrarios. |

Los valores `ap:visit:read` y `ap:visit:write` se conservan por compatibilidad en el contexto, pero no conceden funciones diferenciadas. Toda persona autenticada tiene las mismas funcionalidades. U-04 registra `owner_subject_id` al crear una visita y filtra lecturas y cambios por el `subject` verificado; `siteId` selecciona el contexto asistencial, no una ACL. Timeout, límites, TLS/certificados, conexión y secretos requieren D-01/D-02/D-08/D-09. No registrar bearer, API key, cargas, cursores ni parámetros clínicos.

## API candidata

Contrato fuente: [`atenciones-v1.openapi.yaml`](../aidlc-docs/construction/contracts/atenciones-v1.openapi.yaml). El contrato pasa validaciones locales y el E2E Docker; sigue siendo candidato hasta homologarlo con las rutas del gateway institucional. No existe un ambiente técnico PT.

| Endpoint | Función |
| --- | --- |
| `POST /ap/sync/operations` | Recibe operación y sobres cifrados. Reintento de mismos bytes/ID devuelve el recibo persistido; ID reutilizado o versión desactualizada devuelve `409`. |
| `GET /ap/visits/active?siteId=...&cursor=...` | Lista visitas activas propias del usuario para el contexto indicado; usa cursor cifrado ligado al sujeto y contexto. |
| `GET /ap/visits/{visitId}/snapshot?siteId=...` | Recupera el snapshot cifrado exacto si el usuario autenticado es su propietario; otra cuenta recibe 404 genérico. |
| `GET /ap/session` | Ruta preexistente de contexto AP, conservada. Su proveedor institucional también queda fail-closed hasta D-01. |
| `GET /health/live`, `GET /health/ready` | Probes de proceso y dependencias. Readiness requiere identidad, clave de cursor y SQL con esquema presente. |

Todas las rutas de negocio agregan `X-Request-Id` y `Cache-Control: no-store`. U-04 calcula SHA-256 sobre los bytes JSON recibidos para distinguir reintentos idénticos; no descifra ni escribe el cuerpo en logs. Las versiones candidatas son decimales de 64 bits y deben mapearse con el esquema institucional bajo D-09.

## Persistencia y migración

El adaptador SQL usa una transacción serializable y consultas parametrizadas. El evento protegido, su digest/idempotencia, versión de visita, snapshot, resumen y recibo se confirman juntos; no hay acuse previo al commit. Todas las lecturas y mutaciones filtran por el `subject` propietario. `siteId` se usa para seleccionar el contexto de los datos.

Los `.sql` no viven en este repositorio: están en la carpeta `db/atenciones/` del proyecto. El diseño original `db/atenciones/borradores/001_ap_sync_protected_store.candidate.sql` se conserva como referencia. La migración versionada `db/atenciones/migrations/001_ap_sync_protected_store.sql` crea el almacenamiento protegido en un catálogo dedicado de AP y se aplicó a la base local de E2E. FVL confirmó que local, `dev`, `qas` y `prd` comparten estructura. Antes de habilitar el servicio en cada ambiente se verifica que tenga la misma revisión; solo se aplica la migración si falta. No se ejecutó DDL en bases institucionales y siguen pendientes los permisos de servicio, cifrado, retención y backup.

El evento explícito `VISIT_CLOSED` cambia el estado de recepción a `closed` en la misma transacción que conserva la operación, la copia y el acuse. Sale de la lista activa del servidor. Reenviar la misma operación devuelve su acuse original; las operaciones nuevas sobre una visita cerrada se rechazan. Los cierres históricos se reconcilian con `db/atenciones/migrations/002_ap_closed_visit_status.sql`, fuera del repositorio, a partir de sus operaciones de cierre confirmadas. La consulta conserva el acceso del titular a la copia cerrada. La inactividad no cierra visitas.

## Proyección a las tablas `mat_*` de FVL (HU-01 a HU-34)

Decisión del 2026-12-17: la app envía con el perfil `plain-json-v1` (sin cifrado de aplicación, solo HTTPS) y el servicio guarda cada paso en las tablas clínicas de FVL de `BD_CONTROL_PRENATAL`, **sin tablas nuevas**.

- **Recepción:** no cambia. Guarda la operación en `ap_atencion_operacion` y `ap_atencion_visita` (fuente de verdad) y responde el recibo.
- **Proyector** (`src/projection`): en segundo plano, cada `AP_PROJECTION_INTERVAL_MS` y justo después de cada recibo, toma las operaciones que aún no tienen recibo en `mat_sync_operacion` y escribe en una transacción `mat_episodio`, `mat_visita`, `mat_estado_visita`, `mat_evento`, `mat_ap_elegibilidad` (P-01), `mat_ap_admision` y `mat_antecedente_obstetrico` (P-02), `mat_signos` (P-03), `mat_monitoria_fetal` (P-05), `mat_parametro_version`, `mat_sync_operacion` y `mat_auditoria`. Los identificadores derivan del `operationId` (UUID v5): reprocesar no duplica.
- **Pendientes:** si una operación no se puede guardar (catálogo, dato inválido o pantalla de otra historia), queda un intento fallido en `mat_auditoria` (`accion = 'PROYECCION_PENDIENTE'`, `exito = 0`), el motivo va al log del servicio (`ap-projection-pending`) y se reintenta cada `AP_PROJECTION_RETRY_MINUTES`. Las enviadas con el perfil cifrado `device` quedan como `PROYECCION_NO_LEGIBLE` y no se reintentan.
- **Correcciones:** editar un paso ya enviado crea un evento nuevo que apunta al anterior de la misma visita y clase (`corrige_evento_id`) con el motivo «Edición del paso en la app» (G-15).
- **Requisitos:** permisos `db/atenciones/permisos/ap_mat_hu01_05.sql` (fuera del repositorio). Verificación: `db/atenciones/verificacion/hu01_05.sql`. Se apaga con `AP_PROJECTION_ENABLED=false`.

### HU-06 a HU-11

El traductor (`src/projection/translator.ts`) suma las pantallas de cada rama. En esta rama:

| Pantalla | Tablas |
| --- | --- |
| P-06 Tamizaje | `mat_ap_tamizaje`; si un resultado falta queda pendiente (G-10: el DDL exige los dos) |
| P-04 Evaluación ginecológica | `mat_ap_ginecologia`; borramiento como texto «70 %» (G-08); membranas sin columna (G-06) |
| P-07 Clasificación | `mat_ap_clasificacion` con la conducta que envía la app (G-11), `mat_seleccion` con los 27 criterios de Variables clínicas v3 (G-05) |
| P-09 Hemorragia anteparto | `mat_ap_emergencia` (HEMORRAGIA_ANTEPARTO) y `mat_remision` con destino estándar (G-22) más `mat_remision_estado` INDICADA y, con la hora de salida, TRASLADADA |
| Alertas del motor (P-06, P-04, P-07, P-09) | `mat_alerta` con el código y el nivel que envía la app |

Requisitos adicionales (fuera del repositorio): `db/atenciones/permisos/ap_mat_hu06_11.sql` y `db/atenciones/catalogos/ap_rem_v3.sql`; sin este catálogo, las clasificaciones quedan pendientes con el error 51102. Verificación: `db/atenciones/verificacion/hu06_11.sql`.

### HU-17 a HU-22

| Origen en la app | Tablas |
| --- | --- |
| P-04 con trabajo de parto confirmado, P-14 | `mat_ap_fase`: SIN_TRABAJO, LATENTE (< 5 cm), ACTIVA (5 a 9 cm) o EXPULSIVO (10 cm) |
| P-15 fase latente | `mat_ap_ginecologia` (nueva dilatación) y `mat_ap_fase` |
| P-16 Bishop (`AP_STEP_SAVED` o `AP_LABOR_STEP`) | `mat_ap_induccion` |
| P-17 conducción (`AP_LABOR_STEP`) | `mat_ap_oxitocina`; activa solo con la velocidad registrada (G-17); contracciones de la foto de la visita |
| `AP_PARTOGRAM_OPENED` | `mat_ap_partograma` (id derivado del partograma de la foto) y su primera toma |
| `AP_TAKE_RECORDED` · `AP_TAKE_RECTIFIED` | `mat_ap_partograma_toma`; la rectificación corrige la revisión anterior de la misma toma con «Rectificación de la toma en la app» (G-15); membranas Íntegras → ESTABLES (G-06) |

Fases, inducción, oxitocina y tomas son observaciones repetibles: no corrigen el evento anterior de su clase. Requisitos: `db/atenciones/permisos/ap_mat_hu17_22.sql`. Verificación: `db/atenciones/verificacion/hu17_22.sql`.

### HU-23 a HU-28

| Origen en la app | Tablas |
| --- | --- |
| Hechos `amniotomia`, `analgesia`, `dinamica_adecuada` | `mat_actuacion` (AP_PARTO) |
| `medida_expulsivo` · `medida_reanimacion` · `medida_prolapso` | `mat_actuacion` (AP_PARTO · REANIMACION_FETAL · AP_EMERGENCIA) con dosis y vía cuando la etiqueta las trae |
| `inicio_expulsivo` · `nacimiento` | `mat_ap_fase` EXPULSIVO (`parto_logrado`); con nacimiento, `mat_ap_nacimiento` (vía NULL hasta el egreso, G-16) y `mat_recien_nacido` |
| `decision_remision` · `decision_fallo` (traslado) | `mat_remision` con destino estándar (G-22) y motivo por origen; la detención agrega `mat_ap_fase` ACTIVA con `detencion` |
| `AP_PROTOCOL_STARTED` (reanimación) · `reevaluacion_reanimacion` | `mat_monitoria_fetal` desde la última toma vigente y `mat_reanimacion_fetal`; cada reevaluación corrige la anterior |
| `confirmacion_prolapso` | `mat_ap_emergencia` PROLAPSO_CORDON |

Cada hecho rectificado (`AP_FACT_RECTIFIED`) corrige su revisión anterior con «Rectificación del hecho en la app» (G-15). Las actuaciones se validan contra `mat_opcion` (error 51102). Requisitos: `db/atenciones/permisos/ap_mat_hu23_28.sql` y `db/atenciones/catalogos/ap_actuaciones_hu23_28.sql`. Verificación: `db/atenciones/verificacion/hu23_28.sql`.

### HU-29 a HU-34

| Origen en la app | Tablas |
| --- | --- |
| `uterotonico_alumbramiento` · `hora_alumbramiento` (P-23) | `mat_ap_alumbramiento`, ligado al nacimiento vigente |
| `control_posparto` | `mat_ap_posparto` (tono, presión, dolor, sangrado, lactancia) |
| `evaluacion_anticoncepcion` (P-24) | `mat_ap_anticoncepcion` y `mat_ap_categoria_metodo` (el DIU aplica a cobre y levonorgestrel; «pendiente» y «necesita TEV» quedan como razón) |
| `VISIT_CLOSED` (P-25) | Además del estado CERRADA: `mat_desenlace` (G-12: «Se desconoce» → SE_DESCONOCE), `mat_actuacion` AP_EGRESO por educación entregada, `mat_ap_nacimiento` con la vía cuando el cierre la trae (G-16) y `mat_remision` con el destino real que corrige la remisión anterior |
| `intento_llamada` (Hospital Padrino) | `mat_contacto` con `realizado` = 0: un intento no acredita contacto |

HU-34: cada evento referencia el paquete de reglas en `mat_parametro_version`, que incluye los parámetros clínicos versionados. Requisitos: `db/atenciones/permisos/ap_mat_hu29_34.sql` y `db/atenciones/catalogos/ap_catalogo_hu29_34.sql`. Verificación: `db/atenciones/verificacion/hu29_34.sql`.

## Contenedor y promoción

El `Dockerfile` existente conserva la imagen Node 24 con digest fijado, construcción multi-stage y usuario no privilegiado `node`. La imagen no ejecuta DDL ni incluye `.env`, certificados o secretos. Validar y promover el mismo digest de `dev` a `qas` con configuración y secretos segregados; `prd` requiere aprobaciones operativas. No existe ambiente técnico separado `pt`.

Despliegue en dev: `buildspec.yml` (CodeBuild) construye la imagen, la publica en ECR `ap-atenciones-back-dev` con la etiqueta del commit y `dev-latest`, y genera `imagedefinitions.json` para el contenedor `atenciones` de ECS.

Esta entrega no despliega ni habilita tráfico institucional. Siguen pendientes la homologación de identidad y certificados, el perfil de protección y permiso offline, las reglas de cierre, la verificación de la revisión y permisos SQL de `dev`, conectividad/dispositivo y operación. Las mismas estructuras y publicaciones se promueven sin variación clínica entre ambientes, manteniendo configuración y credenciales separadas.


## Tipos de captura móvil HU-01 a HU-05

Las respuestas Sí / No de AP se originan en el móvil como booleanos JSON `true` / `false`; una respuesta no diligenciada no equivale a `false`. Las listas conservan sus valores canónicos (por ejemplo, `presentacion: "Cefálica"` y `membranas: "Íntegras"`), aunque la etiqueta móvil incluya una explicación. El contrato U-04 recibe bloques protegidos opacos: preserva sus bytes y no convierte las respuestas en cadenas, números o etiquetas. Esta corrección de controles no necesita un cambio de esquema SQL ni del sobre de sincronización.

La prueba HTTP `tests/http/attention.test.ts` verifica la conservación del snapshot y los tipos. `../scripts/test-ap-backend-e2e.mjs` comprueba registro/login, sincronización SQL Server, reenvío idempotente, aislamiento por usuario y recuperación de campos booleanos y listas con datos de prueba. El perfil de protección de producción no se define por los fixtures de esas pruebas.
