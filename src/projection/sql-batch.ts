/**
 * Convierte un plan de proyección en un lote T-SQL idempotente: cada fila se inserta solo si no
 * existe, con identificadores deterministas. Se ejecuta dentro de una transacción.
 * El recibo en `mat_sync_operacion` (tabla de idempotencia de FVL) marca la operación como
 * guardada: si ya existe, el lote termina sin escribir nada.
 */
import type { ProjectionPlan, SqlParam } from "./projection-model.js";
import { CORRECTION_REASON } from "./hu01-05-translator.js";

/** Error de negocio lanzado desde el lote (municipio fuera de `catalogo_municipio`). */
export const MUNICIPIO_NOT_IN_CATALOG = 51101;
/** Error de negocio: un criterio de remisión no está en `mat_opcion` (falta db/atenciones/catalogos/ap_rem_v3.sql). */
export const OPTION_NOT_IN_CATALOG = 51102;

export interface SqlBatch {
  readonly statement: string;
  readonly params: readonly SqlParam[];
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

function identifier(value: string): string {
  if (!IDENTIFIER.test(value)) throw new Error(`Identificador SQL no permitido: ${value}`);
  return value;
}

export function buildProjectionBatch(plan: ProjectionPlan): SqlBatch {
  const params: SqlParam[] = [
    { name: "operation_id", type: "uuid", value: plan.operationId },
    { name: "usuario_id", type: "uuid", value: plan.usuarioId },
    { name: "instalacion_id", type: "uuid", value: plan.instalacionId },
    { name: "episodio_id", type: "uuid", value: plan.episodio.id },
    { name: "abierto_en", type: "datetimeoffset", value: plan.episodio.abiertoEn },
    { name: "visita_id", type: "uuid", value: plan.visita.id },
    { name: "inicio_en", type: "datetimeoffset", value: plan.visita.inicioEn },
    { name: "abierta_id", type: "uuid", value: plan.visita.abiertaId },
    { name: "paso_actual", type: "varchar", value: plan.visita.pasoActual },
    { name: "pv_id", type: "uuid", value: plan.parametroVersion.id },
    { name: "pv_version", type: "nvarchar", value: plan.parametroVersion.version },
    { name: "pv_fuente", type: "nvarchar", value: plan.parametroVersion.fuente.slice(0, 350) },
    { name: "motivo_correccion", type: "nvarchar", value: CORRECTION_REASON },
    { name: "huella", type: "binary32", value: plan.sync.huella },
    { name: "version_base", type: "bigint", value: plan.sync.versionBase },
    { name: "version_resultado", type: "bigint", value: plan.sync.versionResultado },
  ];
  const lines: string[] = [
    "IF EXISTS (SELECT 1 FROM dbo.mat_sync_operacion WITH (UPDLOCK, HOLDLOCK) WHERE id = @operation_id) RETURN;",
    "DECLARE @pv uniqueidentifier;",
    "IF NOT EXISTS (SELECT 1 FROM dbo.mat_parametro_version WITH (UPDLOCK, HOLDLOCK) WHERE app = 'AP' AND [version] = @pv_version)",
    "  INSERT dbo.mat_parametro_version (id, app, [version], fuente) VALUES (@pv_id, 'AP', @pv_version, @pv_fuente);",
    "SELECT @pv = id FROM dbo.mat_parametro_version WHERE app = 'AP' AND [version] = @pv_version;",
    "IF NOT EXISTS (SELECT 1 FROM dbo.mat_episodio WITH (UPDLOCK, HOLDLOCK) WHERE id = @episodio_id)",
    "  INSERT dbo.mat_episodio (id, app, usuario_id, abierto_en) VALUES (@episodio_id, 'AP', @usuario_id, @abierto_en);",
    "IF NOT EXISTS (SELECT 1 FROM dbo.mat_visita WITH (UPDLOCK, HOLDLOCK) WHERE id = @visita_id)",
    "BEGIN",
    "  INSERT dbo.mat_visita (id, episodio_id, app, usuario_id, inicio_en, paso_actual)",
    "    VALUES (@visita_id, @episodio_id, 'AP', @usuario_id, @inicio_en, @paso_actual);",
    "  INSERT dbo.mat_estado_visita (id, visita_id, orden, estado, ocurrido_en, usuario_id)",
    "    VALUES (@abierta_id, @visita_id, 1, 'ABIERTA', @inicio_en, @usuario_id);",
    "END",
    "ELSE IF @paso_actual IS NOT NULL",
    "  UPDATE dbo.mat_visita SET paso_actual = @paso_actual WHERE id = @visita_id;",
  ];

  plan.eventos.forEach((event, index) => {
    const p = `e${index}`;
    params.push(
      { name: `${p}_id`, type: "uuid", value: event.id },
      { name: `${p}_clase`, type: "varchar", value: event.clase },
      { name: `${p}_sucedido`, type: "datetimeoffset", value: event.sucedidoEn },
    );
    const columns = event.columns.map((column) => {
      const name = `${p}_${identifier(column.column)}`;
      params.push({ name, type: column.type, value: column.value });
      return { column: identifier(column.column), param: `@${name}` };
    });
    if (event.includesVisitId) columns.push({ column: "visita_id", param: "@visita_id" });
    lines.push(
      `IF NOT EXISTS (SELECT 1 FROM dbo.mat_evento WHERE id = @${p}_id)`,
      "BEGIN",
    );
    if (event.municipioCodigo) {
      params.push({ name: `${p}_municipio`, type: "varchar", value: event.municipioCodigo });
      lines.push(
        `  IF NOT EXISTS (SELECT 1 FROM dbo.catalogo_municipio WHERE codigo = @${p}_municipio)`,
        "  BEGIN;",
        `    THROW ${MUNICIPIO_NOT_IN_CATALOG}, N'El municipio de la admisión no está en catalogo_municipio (G-18).', 1;`,
        "  END;",
      );
    }
    (event.selecciones ?? []).forEach((selection, index) => {
      const q = `${p}_sel${index}`;
      params.push(
        { name: `${q}_dominio`, type: "varchar", value: selection.dominio },
        { name: `${q}_codigo`, type: "varchar", value: selection.codigo },
        { name: `${q}_respuesta`, type: "bit", value: selection.respuesta },
      );
      lines.push(
        `  IF NOT EXISTS (SELECT 1 FROM dbo.mat_opcion WHERE dominio = @${q}_dominio AND codigo = @${q}_codigo)`,
        "  BEGIN;",
        `    THROW ${OPTION_NOT_IN_CATALOG}, N'Criterio de remisión fuera de mat_opcion: ejecute db/atenciones/catalogos/ap_rem_v3.sql (G-05).', 1;`,
        "  END;",
      );
    });
    (event.opciones ?? []).forEach((option, index) => {
      const q = `${p}_op${index}`;
      params.push(
        { name: `${q}_dominio`, type: "varchar", value: option.dominio },
        { name: `${q}_codigo`, type: "varchar", value: option.codigo },
      );
      lines.push(
        `  IF NOT EXISTS (SELECT 1 FROM dbo.mat_opcion WHERE dominio = @${q}_dominio AND codigo = @${q}_codigo)`,
        "  BEGIN;",
        `    THROW ${OPTION_NOT_IN_CATALOG}, N'Actuación fuera de mat_opcion: ejecute db/atenciones/catalogos/ap_actuaciones_hu23_28.sql.', 1;`,
        "  END;",
      );
    });
    let motivo = "@motivo_correccion";
    if (event.corrige) {
      if (event.corrige.eventoId) params.push({ name: `${p}_corrige`, type: "uuid", value: event.corrige.eventoId });
      params.push({ name: `${p}_motivo`, type: "nvarchar", value: event.corrige.motivo.slice(0, 250) });
      motivo = `@${p}_motivo`;
    }
    lines.push(
      event.corrige?.eventoId
        ? `  DECLARE @${p}_prev uniqueidentifier = (SELECT id FROM dbo.mat_evento WITH (UPDLOCK, HOLDLOCK)\n` +
          `    WHERE id = @${p}_corrige AND visita_id = @visita_id AND clase = @${p}_clase);`
        : event.corrige || event.corrigeAnterior
          ? `  DECLARE @${p}_prev uniqueidentifier = (SELECT TOP (1) id FROM dbo.mat_evento WITH (UPDLOCK, HOLDLOCK)\n` +
            `    WHERE visita_id = @visita_id AND clase = @${p}_clase ORDER BY recibido_en DESC, id DESC);`
          : `  DECLARE @${p}_prev uniqueidentifier = NULL;`,
      "  INSERT dbo.mat_evento (id, visita_id, app, clase, sucedido_en, usuario_id, parametro_version_id, corrige_evento_id, motivo_correccion)",
      `    VALUES (@${p}_id, @visita_id, 'AP', @${p}_clase, @${p}_sucedido, @usuario_id, @pv, @${p}_prev,`,
      `            CASE WHEN @${p}_prev IS NULL THEN NULL ELSE ${motivo} END);`,
      `  INSERT dbo.${identifier(event.table)} (evento_id, ${columns.map((c) => c.column).join(", ")})`,
      `    VALUES (@${p}_id, ${columns.map((c) => c.param).join(", ")});`,
    );
    (event.selecciones ?? []).forEach((_selection, index) => {
      const q = `${p}_sel${index}`;
      lines.push(
        "  INSERT dbo.mat_seleccion (evento_id, dominio, opcion_codigo, respuesta, clase, app)",
        `    VALUES (@${p}_id, @${q}_dominio, @${q}_codigo, @${q}_respuesta, @${p}_clase, 'AP');`,
      );
    });
    (event.alertas ?? []).forEach((alert, index) => {
      const q = `${p}_al${index}`;
      params.push(
        { name: `${q}_id`, type: "uuid", value: alert.id },
        { name: `${q}_codigo`, type: "varchar", value: alert.codigo },
        { name: `${q}_gravedad`, type: "varchar", value: alert.gravedad },
      );
      lines.push(
        "  INSERT dbo.mat_alerta (id, evento_id, codigo, gravedad, visita_id)",
        `    VALUES (@${q}_id, @${p}_id, @${q}_codigo, @${q}_gravedad, @visita_id);`,
      );
    });
    (event.categoriasMetodo ?? []).forEach((category, index) => {
      const q = `${p}_cm${index}`;
      params.push(
        { name: `${q}_metodo`, type: "varchar", value: category.metodo },
        { name: `${q}_categoria`, type: "tinyint", value: category.categoria },
        { name: `${q}_razon`, type: "nvarchar", value: category.razon },
      );
      lines.push(
        "  INSERT dbo.mat_ap_categoria_metodo (evaluacion_id, metodo, categoria, razon)",
        `    VALUES (@${p}_id, @${q}_metodo, @${q}_categoria, @${q}_razon);`,
      );
    });
    (event.recienNacidos ?? []).forEach((newborn, index) => {
      const q = `${p}_rn${index}`;
      params.push(
        { name: `${q}_id`, type: "uuid", value: newborn.id },
        { name: `${q}_ordinal`, type: "smallint", value: newborn.ordinal },
        { name: `${q}_nacido`, type: "datetimeoffset", value: newborn.nacidoEn },
      );
      lines.push(
        "  INSERT dbo.mat_recien_nacido (id, evento_id, ordinal, nacido_en, app, clase)",
        `    VALUES (@${q}_id, @${p}_id, @${q}_ordinal, @${q}_nacido, 'AP', @${p}_clase);`,
      );
    });
    (event.remisionEstados ?? []).forEach((state, index) => {
      const q = `${p}_re${index}`;
      params.push(
        { name: `${q}_id`, type: "uuid", value: state.id },
        { name: `${q}_orden`, type: "int", value: state.orden },
        { name: `${q}_estado`, type: "varchar", value: state.estado },
        { name: `${q}_ocurrido`, type: "datetimeoffset", value: state.ocurridoEn },
        { name: `${q}_detalle`, type: "nvarchar", value: state.detalle },
      );
      lines.push(
        "  INSERT dbo.mat_remision_estado (id, remision_id, orden, estado, ocurrido_en, usuario_id, detalle)",
        `    VALUES (@${q}_id, @${p}_id, @${q}_orden, @${q}_estado, @${q}_ocurrido, @usuario_id, @${q}_detalle);`,
      );
    });
    lines.push("END");
  });

  plan.estados.forEach((state, index) => {
    const p = `s${index}`;
    params.push(
      { name: `${p}_id`, type: "uuid", value: state.id },
      { name: `${p}_estado`, type: "varchar", value: state.estado },
      { name: `${p}_ocurrido`, type: "datetimeoffset", value: state.ocurridoEn },
      { name: `${p}_motivo`, type: "nvarchar", value: state.motivo },
      { name: `${p}_continua`, type: "bit", value: state.continuaAtencion },
    );
    lines.push(
      `IF NOT EXISTS (SELECT 1 FROM dbo.mat_estado_visita WHERE id = @${p}_id)`,
      "BEGIN",
      `  DECLARE @${p}_orden int = (SELECT ISNULL(MAX(orden), 0) + 1 FROM dbo.mat_estado_visita WITH (UPDLOCK, HOLDLOCK) WHERE visita_id = @visita_id);`,
      "  INSERT dbo.mat_estado_visita (id, visita_id, orden, estado, ocurrido_en, usuario_id, motivo, continua_atencion)",
      `    VALUES (@${p}_id, @visita_id, @${p}_orden, @${p}_estado, @${p}_ocurrido, @usuario_id, @${p}_motivo, @${p}_continua);`,
      "END",
    );
  });

  if (plan.cierre) {
    params.push({ name: "fin_en", type: "datetimeoffset", value: plan.cierre.finEn });
    lines.push(
      "UPDATE dbo.mat_visita SET fin_en = @fin_en WHERE id = @visita_id AND fin_en IS NULL AND @fin_en >= inicio_en;",
      "UPDATE dbo.mat_episodio SET cerrado_en = @fin_en WHERE id = @episodio_id AND cerrado_en IS NULL AND @fin_en >= abierto_en;",
    );
  }

  lines.push(
    "IF NOT EXISTS (SELECT 1 FROM dbo.mat_sync_operacion WHERE id = @operation_id)",
    "  INSERT dbo.mat_sync_operacion (id, instalacion_id, usuario_id, app, visita_id, objeto_id, tipo_objeto, huella, version_base, version_resultado, estado)",
    "    VALUES (@operation_id, @instalacion_id, @usuario_id, 'AP', @visita_id, @visita_id, 'VISITA', @huella,",
    "            CASE WHEN @version_base IS NULL THEN NULL ELSE CONVERT(binary(8), @version_base) END,",
    "            CONVERT(binary(8), @version_resultado), 'APLICADA');",
    "IF NOT EXISTS (SELECT 1 FROM dbo.mat_auditoria WHERE objeto_id = @operation_id AND accion = 'PROYECCION')",
    "  INSERT dbo.mat_auditoria (app, usuario_id, visita_id, ocurrido_en, accion, objeto_tipo, objeto_id, exito)",
    "    VALUES ('AP', @usuario_id, @visita_id, SYSDATETIMEOFFSET(), 'PROYECCION', 'OPERACION', @operation_id, 1);",
  );
  return { statement: lines.join("\n"), params };
}
