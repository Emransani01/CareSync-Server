import { describe, expect, it } from "vitest";

import {
  DEFAULT_STRIPE_CANCEL_URL,
  DEFAULT_STRIPE_SUCCESS_URL,
  loadStripeConfig,
} from "../src/config/stripe.js";
import { AppError } from "../src/utils/appError.js";

describe("loadStripeConfig", () => {
  it("loads required Stripe Test Mode values with safe default redirect URLs", () => {
    const config = loadStripeConfig({
      STRIPE_SECRET_KEY: "sk_test_unit_secret",
      STRIPE_WEBHOOK_SECRET: "whsec_unit_webhook",
    } as NodeJS.ProcessEnv);
    expect(config).toEqual({
      secretKey: "sk_test_unit_secret",
      webhookSecret: "whsec_unit_webhook",
      checkoutSuccessUrl: DEFAULT_STRIPE_SUCCESS_URL,
      checkoutCancelUrl: DEFAULT_STRIPE_CANCEL_URL,
    });
    expect(Object.isFrozen(config)).toBe(true);
  });

  it("applies optional publishable key and redirect URL overrides", () => {
    const config = loadStripeConfig({
      STRIPE_SECRET_KEY: "sk_test_unit_secret",
      STRIPE_WEBHOOK_SECRET: "whsec_unit_webhook",
      STRIPE_PUBLISHABLE_KEY: "pk_test_unit_publishable",
      STRIPE_CHECKOUT_SUCCESS_URL:
        "https://caresync.test/success?session_id={CHECKOUT_SESSION_ID}",
      STRIPE_CHECKOUT_CANCEL_URL: "https://caresync.test/cancel",
    } as NodeJS.ProcessEnv);
    expect(config).toEqual({
      secretKey: "sk_test_unit_secret",
      webhookSecret: "whsec_unit_webhook",
      publishableKey: "pk_test_unit_publishable",
      checkoutSuccessUrl:
        "https://caresync.test/success?session_id={CHECKOUT_SESSION_ID}",
      checkoutCancelUrl: "https://caresync.test/cancel",
    });
  });

  it("fails closed on missing secrets without echoing supplied values", async () => {
    const caught = await Promise.resolve()
      .then(() =>
        loadStripeConfig({
          STRIPE_SECRET_KEY: "sk_test_SUPERSECRET_VALUE",
          STRIPE_WEBHOOK_SECRET: "",
        } as NodeJS.ProcessEnv),
      )
      .catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(AppError);
    const appError = caught as AppError;
    expect(appError.statusCode).toBe(500);
    expect(appError.code).toBe("STRIPE_INVALID_CONFIGURATION");
    expect(appError.message).toContain("STRIPE_WEBHOOK_SECRET");
    expect(appError.message).not.toContain("SUPERSECRET_VALUE");
  });

  it("rejects invalid redirect URL templates", () => {
    for (const invalid of [
      "ftp://caresync.test/success",
      "not-a-url",
      "https://user:password@caresync.test/success",
    ]) {
      expect(() =>
        loadStripeConfig({
          STRIPE_SECRET_KEY: "sk_test_unit_secret",
          STRIPE_WEBHOOK_SECRET: "whsec_unit_webhook",
          STRIPE_CHECKOUT_SUCCESS_URL: invalid,
        } as NodeJS.ProcessEnv),
      ).toThrow(/STRIPE_CHECKOUT_SUCCESS_URL/);
    }
  });

  it("requires explicit non-loopback return URLs in production", () => {
    const base = {
      NODE_ENV: "production",
      STRIPE_SECRET_KEY: "sk_test_unit_secret",
      STRIPE_WEBHOOK_SECRET: "whsec_unit_webhook",
    };
    for (const overrides of [
      {},
      { STRIPE_CHECKOUT_SUCCESS_URL: "https://caresync.test/success" },
      { STRIPE_CHECKOUT_CANCEL_URL: "https://caresync.test/cancel" },
      {
        STRIPE_CHECKOUT_SUCCESS_URL: "http://localhost:3000/success",
        STRIPE_CHECKOUT_CANCEL_URL: "https://caresync.test/cancel",
      },
      {
        STRIPE_CHECKOUT_SUCCESS_URL: "https://caresync.test/success",
        STRIPE_CHECKOUT_CANCEL_URL: "http://127.0.0.1:3000/cancel",
      },
      {
        STRIPE_CHECKOUT_SUCCESS_URL: "https://care.localhost/success",
        STRIPE_CHECKOUT_CANCEL_URL: "https://caresync.test/cancel",
      },
      {
        STRIPE_CHECKOUT_SUCCESS_URL: "http://[::1]:3000/success",
        STRIPE_CHECKOUT_CANCEL_URL: "https://caresync.test/cancel",
      },
    ]) {
      expect(() =>
        loadStripeConfig({ ...base, ...overrides } as NodeJS.ProcessEnv),
      ).toThrow(/STRIPE_CHECKOUT_/);
    }

    const valid = loadStripeConfig({
      ...base,
      STRIPE_CHECKOUT_SUCCESS_URL:
        "https://caresync.test/success?session_id={CHECKOUT_SESSION_ID}",
      STRIPE_CHECKOUT_CANCEL_URL: "https://caresync.test/cancel",
    } as NodeJS.ProcessEnv);
    expect(valid.checkoutSuccessUrl).toBe(
      "https://caresync.test/success?session_id={CHECKOUT_SESSION_ID}",
    );
    expect(valid.checkoutCancelUrl).toBe("https://caresync.test/cancel");
  });

  it("enforces Stripe mode key prefixes and never mixes test and live values", () => {
    const base = {
      STRIPE_SECRET_KEY: "sk_test_unit_secret",
      STRIPE_WEBHOOK_SECRET: "whsec_unit_webhook",
    };

    // A live key in the default test mode is rejected.
    expect(() =>
      loadStripeConfig({
        ...base,
        STRIPE_SECRET_KEY: "sk_live_unit_secret",
      } as NodeJS.ProcessEnv),
    ).toThrow(/STRIPE_SECRET_KEY/);

    // A live publishable key must not be mixed with a test secret key.
    expect(() =>
      loadStripeConfig({
        ...base,
        STRIPE_PUBLISHABLE_KEY: "pk_live_unit_publishable",
      } as NodeJS.ProcessEnv),
    ).toThrow(/STRIPE_PUBLISHABLE_KEY/);

    // Webhook secrets must look like Stripe webhook secrets.
    expect(() =>
      loadStripeConfig({
        ...base,
        STRIPE_WEBHOOK_SECRET: "unit_webhook_secret",
      } as NodeJS.ProcessEnv),
    ).toThrow(/STRIPE_WEBHOOK_SECRET/);

    // Explicit live mode accepts consistently live values...
    const live = loadStripeConfig({
      ...base,
      STRIPE_MODE: "live",
      STRIPE_SECRET_KEY: "sk_live_unit_secret",
      STRIPE_PUBLISHABLE_KEY: "pk_live_unit_publishable",
    } as NodeJS.ProcessEnv);
    expect(live.secretKey).toBe("sk_live_unit_secret");
    expect(live.publishableKey).toBe("pk_live_unit_publishable");

    // ...and rejects test values.
    expect(() =>
      loadStripeConfig({
        ...base,
        STRIPE_MODE: "live",
      } as NodeJS.ProcessEnv),
    ).toThrow(/STRIPE_SECRET_KEY/);

    // Unknown modes fail closed.
    expect(() =>
      loadStripeConfig({
        ...base,
        STRIPE_MODE: "sandbox",
      } as NodeJS.ProcessEnv),
    ).toThrow(/STRIPE_MODE/);
  });

  it("never echoes key values in mode errors", () => {
    const caught = (() => {
      try {
        loadStripeConfig({
          STRIPE_SECRET_KEY: "sk_live_SUPERSECRET_VALUE",
          STRIPE_WEBHOOK_SECRET: "whsec_unit_webhook",
        } as NodeJS.ProcessEnv);
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).code).toBe("STRIPE_INVALID_CONFIGURATION");
    expect((caught as Error).message).not.toContain("SUPERSECRET_VALUE");
    expect((caught as Error).message).not.toContain("sk_live_");
  });

  it("keeps localhost defaults available outside production", () => {
    const config = loadStripeConfig({
      NODE_ENV: "development",
      STRIPE_SECRET_KEY: "sk_test_unit_secret",
      STRIPE_WEBHOOK_SECRET: "whsec_unit_webhook",
      STRIPE_CHECKOUT_SUCCESS_URL: "http://localhost:3000/success",
    } as NodeJS.ProcessEnv);
    expect(config.checkoutSuccessUrl).toBe("http://localhost:3000/success");
    expect(config.checkoutCancelUrl).toBe(DEFAULT_STRIPE_CANCEL_URL);
  });

  it("treats blank optional values as unset so deployment templates can leave them empty", () => {
    const development = loadStripeConfig({
      NODE_ENV: "development",
      STRIPE_SECRET_KEY: "sk_test_unit_secret",
      STRIPE_WEBHOOK_SECRET: "whsec_unit_webhook",
      STRIPE_PUBLISHABLE_KEY: "   ",
      STRIPE_CHECKOUT_SUCCESS_URL: "",
      STRIPE_CHECKOUT_CANCEL_URL: " ",
    } as NodeJS.ProcessEnv);
    expect(development.publishableKey).toBeUndefined();
    expect(development.checkoutSuccessUrl).toBe(DEFAULT_STRIPE_SUCCESS_URL);
    expect(development.checkoutCancelUrl).toBe(DEFAULT_STRIPE_CANCEL_URL);

    expect(() =>
      loadStripeConfig({
        NODE_ENV: "production",
        STRIPE_SECRET_KEY: "sk_test_unit_secret",
        STRIPE_WEBHOOK_SECRET: "whsec_unit_webhook",
        STRIPE_CHECKOUT_SUCCESS_URL: "   ",
        STRIPE_CHECKOUT_CANCEL_URL: "",
      } as NodeJS.ProcessEnv),
    ).toThrow(/STRIPE_CHECKOUT_/);
  });
});
