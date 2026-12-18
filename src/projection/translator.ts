/**
 * Traductor de operaciones a las tablas `mat_*`: suma las pantallas y los tipos de evento de cada
 * rama de historias (HU-01 a HU-05, HU-06 a HU-11, HU-17 a HU-22, HU-23 a HU-28, HU-29 a HU-34). Una rama posterior puede
 * reemplazar la pantalla de una anterior para sumarle datos (por ejemplo, P-04 con la fase).
 */
import { HU01_05_STEPS, translateHu01To05 } from "./hu01-05-translator.js";
import { HU06_11_STEPS } from "./hu06-11-translator.js";
import { HU17_22_EVENTS, HU17_22_STEPS } from "./hu17-22-translator.js";
import { HU23_28_EVENTS } from "./hu23-28-translator.js";
import { HU29_34_EVENTS } from "./hu29-34-translator.js";
import type { ProjectionPlan, ProjectionSource } from "./projection-model.js";

export const PROJECTION_STEPS = { ...HU01_05_STEPS, ...HU06_11_STEPS, ...HU17_22_STEPS } as const;
export const PROJECTION_EVENTS = { ...HU17_22_EVENTS, ...HU23_28_EVENTS, ...HU29_34_EVENTS } as const;

export function translateOperation(source: ProjectionSource): ProjectionPlan {
  return translateHu01To05(source, PROJECTION_STEPS, PROJECTION_EVENTS);
}
