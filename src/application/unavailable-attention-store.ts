/**
 * Attention store that fails closed when no institutional storage is configured.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import type { AttentionStore } from "./ports.js";
import { unavailable } from "../domain/errors.js";

export class UnavailableAttentionStore implements AttentionStore {
  async isReady(): Promise<boolean> {
    return false;
  }

  async submit(): Promise<never> {
    throw unavailable();
  }

  async listActive(): Promise<never> {
    throw unavailable();
  }

  async getVisit(): Promise<never> {
    throw unavailable();
  }
}
