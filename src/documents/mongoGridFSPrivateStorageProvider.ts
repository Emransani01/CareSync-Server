import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import mongoose from "mongoose";

import { AppError } from "../utils/appError.js";
import type {
  PrivateStorageObject,
  PrivateStorageProvider,
  PutPrivateObjectInput,
  PutPrivateObjectResult,
} from "./privateStorageProvider.js";

const KEY_PREFIX = "gridfs:";
const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;
const BUCKET_NAME = "private_documents";

function databaseUnavailable(): AppError {
  return new AppError(
    503,
    "DATABASE_NOT_CONNECTED",
    "Private document storage requires a database connection.",
  );
}

/**
 * Durable private object storage backed by MongoDB GridFS. Bytes live in the
 * configured database (surviving process restarts) behind opaque ObjectId keys;
 * no public URL exists. Metadata records keep the GridFS key in a sensitive
 * field just like the in-memory test provider.
 */
export class MongoGridFSPrivateStorageProvider
  implements PrivateStorageProvider
{
  public readonly providerName = "mongodb-gridfs";

  private getBucket(): mongoose.mongo.GridFSBucket {
    const database = mongoose.connection.db;
    if (!database || mongoose.connection.readyState !== 1) {
      throw databaseUnavailable();
    }
    return new mongoose.mongo.GridFSBucket(database, {
      bucketName: BUCKET_NAME,
    });
  }

  private parseKey(key: string): mongoose.mongo.ObjectId | null {
    if (!key.startsWith(KEY_PREFIX)) {
      return null;
    }
    const hex = key.slice(KEY_PREFIX.length);
    return OBJECT_ID_PATTERN.test(hex)
      ? new mongoose.mongo.ObjectId(hex)
      : null;
  }

  async putObject(
    input: PutPrivateObjectInput,
  ): Promise<PutPrivateObjectResult> {
    const bucket = this.getBucket();
    const upload = bucket.openUploadStream(randomUUID(), {
      metadata: { mimeType: input.mimeType },
    });
    await pipeline(Readable.from([input.bytes]), upload);
    return { key: `${KEY_PREFIX}${upload.id.toString()}` };
  }

  async getObject(key: string): Promise<PrivateStorageObject | null> {
    const objectId = this.parseKey(key);
    if (!objectId) {
      return null;
    }
    const bucket = this.getBucket();
    const files = await bucket
      .find({ _id: objectId })
      .limit(1)
      .toArray();
    const file = files[0];
    if (!file) {
      return null;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of bucket.openDownloadStream(objectId)) {
      chunks.push(Buffer.from(chunk));
    }

    const metadata = file.metadata as { mimeType?: unknown } | undefined;
    return {
      bytes: Buffer.concat(chunks),
      ...(typeof metadata?.mimeType === "string"
        ? { mimeType: metadata.mimeType }
        : {}),
    };
  }

  async deleteObject(key: string): Promise<void> {
    const objectId = this.parseKey(key);
    if (!objectId) {
      return;
    }
    const bucket = this.getBucket();
    try {
      await bucket.delete(objectId);
    } catch {
      // Missing objects are already deleted; deletion is idempotent.
    }
  }
}
