import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  connectDatabase,
  disconnectDatabase,
} from "../src/config/database.js";
import { MongoGridFSPrivateStorageProvider } from "../src/documents/mongoGridFSPrivateStorageProvider.js";

const TEST_DB_NAME = "caresync_gridfs_storage_integration_test";
const LOCAL_HOST = "127.0.0.1";

let replSet: MongoMemoryReplSet | undefined;
let expectedMongoPort = 0;
let storage: MongoGridFSPrivateStorageProvider;

function assertIsolatedTestConnection(): void {
  const connection = mongoose.connection;
  if (
    !replSet ||
    expectedMongoPort <= 0 ||
    connection.readyState !== 1 ||
    connection.name !== TEST_DB_NAME ||
    connection.host !== LOCAL_HOST ||
    connection.port !== expectedMongoPort
  ) {
    throw new Error(
      "Refusing to run GridFS storage integration test outside the isolated in-memory MongoDB test database.",
    );
  }
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    replSet: {
      count: 1,
      dbName: TEST_DB_NAME,
      storageEngine: "wiredTiger",
    },
  });
  const port = replSet.servers[0]?.instanceInfo?.port;
  if (!port) {
    throw new Error("In-memory MongoDB replica set did not expose a port.");
  }
  expectedMongoPort = port;
  await connectDatabase(replSet.getUri(TEST_DB_NAME));
  assertIsolatedTestConnection();
  storage = new MongoGridFSPrivateStorageProvider();
}, 180_000);

afterAll(async () => {
  const memoryServer = replSet;
  try {
    if (
      memoryServer &&
      expectedMongoPort > 0 &&
      mongoose.connection.readyState === 1 &&
      mongoose.connection.name === TEST_DB_NAME &&
      mongoose.connection.host === LOCAL_HOST &&
      mongoose.connection.port === expectedMongoPort
    ) {
      await mongoose.connection.dropDatabase();
    }
  } finally {
    try {
      await disconnectDatabase();
    } finally {
      if (memoryServer) {
        await memoryServer.stop();
      }
    }
  }
}, 60_000);

describe("MongoGridFSPrivateStorageProvider", () => {
  it("stores, reads, and deletes private bytes with opaque keys", async () => {
    assertIsolatedTestConnection();
    const bytes = Buffer.from("%PDF-1.4\nSynthetic private document\n%%EOF");
    const stored = await storage.putObject({
      bytes,
      mimeType: "application/pdf",
    });

    expect(stored.key).toMatch(/^gridfs:[a-f0-9]{24}$/);
    const fetched = await storage.getObject(stored.key);
    expect(fetched?.bytes.equals(bytes)).toBe(true);
    expect(fetched?.mimeType).toBe("application/pdf");
    expect(await storage.getObject("not-a-key")).toBeNull();
    expect(await storage.getObject("gridfs:zzzz")).toBeNull();

    expect(
      await mongoose.connection
        .db!.collection("private_documents.files")
        .countDocuments({}),
    ).toBe(1);

    await storage.deleteObject(stored.key);
    expect(await storage.getObject(stored.key)).toBeNull();
    // Deletion is idempotent.
    await expect(storage.deleteObject(stored.key)).resolves.toBeUndefined();
  });

  it("keeps binary objects independent and durable across provider instances", async () => {
    assertIsolatedTestConnection();
    const first = Buffer.from([0x00, 0xff, 0x10, 0x20, 0x00]);
    const second = Buffer.from("second object", "utf8");
    const firstStored = await storage.putObject({
      bytes: first,
      mimeType: "image/png",
    });
    const secondStored = await storage.putObject({
      bytes: second,
      mimeType: "text/plain",
    });
    expect(firstStored.key).not.toBe(secondStored.key);

    const otherInstance = new MongoGridFSPrivateStorageProvider();
    expect((await otherInstance.getObject(firstStored.key))?.bytes).toEqual(
      first,
    );
    expect((await otherInstance.getObject(secondStored.key))?.bytes).toEqual(
      second,
    );

    await storage.deleteObject(firstStored.key);
    expect(await storage.getObject(firstStored.key)).toBeNull();
    expect(await storage.getObject(secondStored.key)).not.toBeNull();
    await storage.deleteObject(secondStored.key);
  });
});
