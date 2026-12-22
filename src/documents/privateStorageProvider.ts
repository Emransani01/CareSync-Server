/**
 * Provider-neutral private object storage boundary.
 *
 * Implementations must never return public URLs. Objects are addressed only by
 * opaque storage keys that are persisted separately from public metadata and
 * are never exposed through API DTOs.
 */
export interface PrivateStorageObject {
  bytes: Buffer;
  mimeType?: string;
}

export interface PutPrivateObjectInput {
  bytes: Buffer;
  mimeType: string;
}

export interface PutPrivateObjectResult {
  key: string;
}

export interface PrivateStorageProvider {
  readonly providerName: string;
  putObject(input: PutPrivateObjectInput): Promise<PutPrivateObjectResult>;
  getObject(key: string): Promise<PrivateStorageObject | null>;
  deleteObject(key: string): Promise<void>;
}
