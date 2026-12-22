import { describe, expect, it } from "vitest";

import { MongoGridFSPrivateStorageProvider } from "../src/documents/mongoGridFSPrivateStorageProvider.js";

describe("MongoGridFSPrivateStorageProvider without a database", () => {
  it("fails closed with a 503 instead of pretending to store bytes", async () => {
    const storage = new MongoGridFSPrivateStorageProvider();
    await expect(
      storage.putObject({
        bytes: Buffer.from("synthetic"),
        mimeType: "text/plain",
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: "DATABASE_NOT_CONNECTED",
    });
    await expect(storage.getObject("gridfs:000000000000000000000000")).rejects.toMatchObject(
      { statusCode: 503 },
    );
  });
});
