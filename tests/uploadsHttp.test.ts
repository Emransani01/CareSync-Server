import type { Server } from "node:http";

import { Types } from "mongoose";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/authService.js";
import type { AuthConfig } from "../src/config/auth.js";
import type {
  ImageUploadInput,
  ImageUploadResult,
  ImageUploader,
} from "../src/uploads/imageUploader.js";
import { makeTestAuthConfig } from "./helpers/authTestUtils.js";
import { InMemoryAuthRepository } from "./helpers/inMemoryAuthRepository.js";

const NOW = new Date("2026-08-01T10:00:00.000Z");
const config: AuthConfig = makeTestAuthConfig();
const openServers: Server[] = [];
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (!server) {
      continue;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
});

class FakeImageUploader implements ImageUploader {
  public readonly providerName = "fake-image-uploader";
  public readonly calls: ImageUploadInput[] = [];
  public result: ImageUploadResult = {
    url: "https://images.example.test/avatar.png",
  };
  public failure: Error | undefined;

  async uploadImage(input: ImageUploadInput): Promise<ImageUploadResult> {
    this.calls.push(input);
    if (this.failure) {
      throw this.failure;
    }
    return this.result;
  }
}

interface TestContext {
  baseUrl: string;
  repository: InMemoryAuthRepository;
  authService: AuthService;
  uploader: FakeImageUploader;
}

async function startTestApp(
  uploader: FakeImageUploader = new FakeImageUploader(),
): Promise<TestContext> {
  const repository = new InMemoryAuthRepository(() => NOW);
  const authService = new AuthService({
    repository,
    config,
    now: () => NOW,
  });
  const app = createApp({
    config,
    repository,
    authService,
    imageUploader: uploader,
    authRateLimit: { limit: 10_000, windowMs: 60_000 },
  });

  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  openServers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Test server did not expose a TCP port.");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    repository,
    authService,
    uploader,
  };
}

async function seedUser(
  context: TestContext,
  role: "admin" | "operator" | "patient" = "patient",
): Promise<{ id: string; token: string }> {
  const suffix = new Types.ObjectId().toHexString();
  const user = await context.repository.createUser({
    name: `Synthetic ${role}`,
    email: `${role}-${suffix}@example.test`,
    role,
    status: "active",
    emailVerified: true,
  });
  const session = await context.authService.issueSessionForUser(user);
  return { id: user.id, token: session.accessToken };
}

interface HttpResult {
  status: number;
  body: unknown;
  text: string;
}

async function upload(
  baseUrl: string,
  payload: unknown,
  token?: string,
): Promise<HttpResult> {
  const response = await fetch(`${baseUrl}/api/v1/uploads/profile-image`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  const body: unknown = text.length > 0 ? JSON.parse(text) : undefined;
  return { status: response.status, body, text };
}

function validPayload() {
  return {
    mimeType: "image/png",
    contentBase64: PNG_BYTES.toString("base64"),
  };
}

describe("profile image upload HTTP endpoint", () => {
  it("requires authentication", async () => {
    const context = await startTestApp();
    const result = await upload(context.baseUrl, validPayload());
    expect(result.status).toBe(401);
    expect(result.body).toMatchObject({
      success: false,
      error: { code: "AUTH_REQUIRED" },
    });
    expect(context.uploader.calls).toHaveLength(0);
  });

  it("uploads, persists the returned URL, and exposes it on the profile", async () => {
    const context = await startTestApp();
    const user = await seedUser(context);

    const result = await upload(context.baseUrl, validPayload(), user.token);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      success: true,
      data: { avatarUrl: "https://images.example.test/avatar.png" },
    });
    expect(result.text).not.toContain(PNG_BYTES.toString("base64"));
    expect(result.text).not.toContain("SENTINEL");

    expect(context.repository.userById(user.id)?.avatarUrl).toBe(
      "https://images.example.test/avatar.png",
    );
    expect(context.uploader.calls).toHaveLength(1);
    expect(context.uploader.calls[0]?.mimeType).toBe("image/png");

    const me = await fetch(`${context.baseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer ${user.token}` },
    });
    const meBody = (await me.json()) as {
      data: { user: { avatarUrl?: string } };
    };
    expect(meBody.data.user.avatarUrl).toBe(
      "https://images.example.test/avatar.png",
    );
  });

  it("allows every authenticated role to upload its own profile image", async () => {
    const context = await startTestApp();
    for (const role of ["patient", "operator", "admin"] as const) {
      const user = await seedUser(context, role);
      const result = await upload(context.baseUrl, validPayload(), user.token);
      expect(result.status).toBe(200);
      expect(context.repository.userById(user.id)?.avatarUrl).toBe(
        "https://images.example.test/avatar.png",
      );
    }
  });

  it("rejects unsupported types, mismatched content, and unknown fields", async () => {
    const context = await startTestApp();
    const user = await seedUser(context);
    const base64 = PNG_BYTES.toString("base64");

    const cases: Array<[unknown, number, string]> = [
      [{ mimeType: "image/gif", contentBase64: base64 }, 400, "VALIDATION_ERROR"],
      [{ mimeType: "application/pdf", contentBase64: base64 }, 400, "VALIDATION_ERROR"],
      [{ mimeType: "image/png", contentBase64: "not base64!" }, 400, "VALIDATION_ERROR"],
      [
        { mimeType: "image/png", contentBase64: base64, userId: new Types.ObjectId().toHexString() },
        400,
        "VALIDATION_ERROR",
      ],
      [
        { mimeType: "image/png", contentBase64: JPEG_BYTES.toString("base64") },
        400,
        "IMAGE_UPLOAD_REJECTED",
      ],
    ];

    for (const [payload, status, code] of cases) {
      const result = await upload(context.baseUrl, payload, user.token);
      expect(result.status).toBe(status);
      expect(result.body).toMatchObject({ success: false, error: { code } });
    }
    expect(context.uploader.calls).toHaveLength(0);
    expect(context.repository.userById(user.id)?.avatarUrl).toBeUndefined();
  });

  it("maps provider failure to a generic error without persisting", async () => {
    const context = await startTestApp();
    const user = await seedUser(context);
    context.uploader.failure = new Error("provider failed with SENTINEL-KEY");

    const result = await upload(context.baseUrl, validPayload(), user.token);
    expect(result.status).toBe(502);
    expect(result.body).toMatchObject({
      success: false,
      error: { code: "IMAGE_UPLOAD_FAILED" },
    });
    expect(result.text).not.toContain("SENTINEL-KEY");
    expect(context.repository.userById(user.id)?.avatarUrl).toBeUndefined();
  });
});
