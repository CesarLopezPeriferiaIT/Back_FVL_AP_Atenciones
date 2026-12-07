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
