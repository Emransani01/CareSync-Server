import { randomUUID } from "node:crypto";

import type {
  PrivateStorageObject,
  PrivateStorageProvider,
  PutPrivateObjectInput,
  PutPrivateObjectResult,
} from "./privateStorageProvider.js";

interface StoredObject {
  bytes: Buffer;
  mimeType: string;
}

/**
 * In-memory private storage used for local tests and default development.
 * It performs no network calls, exposes no URLs, and keeps bytes isolated
 * behind opaque keys.
 */
export class MockPrivateStorageProvider implements PrivateStorageProvider {
  public readonly providerName = "mock-private-storage";
  private readonly objects = new Map<string, StoredObject>();

  async putObject(
    input: PutPrivateObjectInput,
  ): Promise<PutPrivateObjectResult> {
    const key = `mock-private/${randomUUID()}`;
    this.objects.set(key, {
      bytes: Buffer.from(input.bytes),
      mimeType: input.mimeType,
    });
    return { key };
  }

  async getObject(key: string): Promise<PrivateStorageObject | null> {
    const stored = this.objects.get(key);
    if (!stored) {
      return null;
    }
    return {
      bytes: Buffer.from(stored.bytes),
      mimeType: stored.mimeType,
    };
  }

  async deleteObject(key: string): Promise<void> {
    this.objects.delete(key);
  }

  objectCount(): number {
    return this.objects.size;
  }

  hasObject(key: string): boolean {
    return this.objects.has(key);
  }
}
