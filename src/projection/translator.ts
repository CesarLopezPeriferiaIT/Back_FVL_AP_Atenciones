/**
 * Traductor de operaciones a las tablas `mat_*`: suma las pantallas de cada rama de historias.
 * Cada rama agrega su mapa de pantallas aquí (HU-01 a HU-05, HU-06 a HU-11, ...).
 */
import { HU01_05_STEPS, translateHu01To05 } from "./hu01-05-translator.js";
import { HU06_11_STEPS } from "./hu06-11-translator.js";
import type { ProjectionPlan, ProjectionSource } from "./projection-model.js";

export const PROJECTION_STEPS = { ...HU01_05_STEPS, ...HU06_11_STEPS } as const;

export function translateOperation(source: ProjectionSource): ProjectionPlan {
  return translateHu01To05(source, PROJECTION_STEPS);
}
