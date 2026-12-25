import dotenv from "dotenv";
import { z } from "zod";

import { AppError } from "../utils/appError.js";

dotenv.config({ quiet: true });

export const DEFAULT_STRIPE_SUCCESS_URL =
  "http://localhost:3000/payments/success?session_id={CHECKOUT_SESSION_ID}";
export const DEFAULT_STRIPE_CANCEL_URL =
  "http://localhost:3000/payments/cancel";

// Hosting dashboards often store untouched optional variables as empty strings.
// An empty optional value must behave like an unset variable rather than
// failing the key-prefix check or bypassing the default return URLs.
const optionalTrimmedString = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim().length === 0 ? undefined : value,
  z.string().trim().optional(),
);

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  // Test Mode is the default; live mode must be requested explicitly and
  // every key must then match it. Test and live values are never mixed.
  STRIPE_MODE: z.enum(["test", "live"]).default("test"),
  STRIPE_SECRET_KEY: z
    .string()
    .trim()
    .min(1, "STRIPE_SECRET_KEY is required"),
  STRIPE_WEBHOOK_SECRET: z
    .string()
    .trim()
    .min(1, "STRIPE_WEBHOOK_SECRET is required"),
  STRIPE_PUBLISHABLE_KEY: optionalTrimmedString,
  STRIPE_CHECKOUT_SUCCESS_URL: optionalTrimmedString,
  STRIPE_CHECKOUT_CANCEL_URL: optionalTrimmedString,
});

export type StripeConfig = Readonly<{
  secretKey: string;
  webhookSecret: string;
  publishableKey?: string;
  checkoutSuccessUrl: string;
  checkoutCancelUrl: string;
}>;

function validateRedirectUrl(
  value: string,
  name: string,
): string {
  // Stripe substitutes `{CHECKOUT_SESSION_ID}` at redirect time; validate the
  // surrounding URL with a harmless placeholder so the template is preserved.
  const candidate = value.replaceAll("{CHECKOUT_SESSION_ID}", "session_id");
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new AppError(
      500,
      "STRIPE_INVALID_CONFIGURATION",
      `Invalid Stripe environment configuration: ${name} must be a valid http(s) URL.`,
    );
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password
  ) {
    throw new AppError(
      500,
      "STRIPE_INVALID_CONFIGURATION",
      `Invalid Stripe environment configuration: ${name} must be an http(s) URL without credentials.`,
    );
  }
  return value;
}

const LOOPBACK_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
  "0.0.0.0",
]);

function isLoopbackRedirect(value: string): boolean {
  const candidate = value.replaceAll("{CHECKOUT_SESSION_ID}", "session_id");
  try {
    const hostname = new URL(candidate).hostname.toLowerCase();
    return (
      LOOPBACK_HOSTNAMES.has(hostname) || hostname.endsWith(".localhost")
    );
  } catch {
    return false;
  }
}

/**
 * Loads Stripe Test Mode configuration. Secret values are never included in
 * validation messages. The server fails closed when required keys are absent.
 */
export function loadStripeConfig(
  rawEnv: NodeJS.ProcessEnv = process.env,
): StripeConfig {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = [
      ...new Set(
        parsed.error.issues.map((issue) => {
          const key = issue.path.join(".") || "environment";
          return `${key}: ${issue.message}`;
        }),
      ),
    ];
    throw new AppError(
      500,
      "STRIPE_INVALID_CONFIGURATION",
      `Invalid Stripe environment configuration: ${issues.join("; ")}`,
    );
  }

  const nodeEnv = parsed.data.NODE_ENV;
  const stripeMode = parsed.data.STRIPE_MODE;
  const expectedSecretPrefix = stripeMode === "test" ? "sk_test_" : "sk_live_";
  const expectedPublishablePrefix =
    stripeMode === "test" ? "pk_test_" : "pk_live_";

  if (!parsed.data.STRIPE_SECRET_KEY.startsWith(expectedSecretPrefix)) {
    throw new AppError(
      500,
      "STRIPE_INVALID_CONFIGURATION",
      `Invalid Stripe environment configuration: STRIPE_SECRET_KEY must match STRIPE_MODE=${stripeMode}.`,
    );
  }
  if (!parsed.data.STRIPE_WEBHOOK_SECRET.startsWith("whsec_")) {
    throw new AppError(
      500,
      "STRIPE_INVALID_CONFIGURATION",
      "Invalid Stripe environment configuration: STRIPE_WEBHOOK_SECRET must start with whsec_.",
    );
  }
  if (
    parsed.data.STRIPE_PUBLISHABLE_KEY !== undefined &&
    !parsed.data.STRIPE_PUBLISHABLE_KEY.startsWith(expectedPublishablePrefix)
  ) {
    throw new AppError(
      500,
      "STRIPE_INVALID_CONFIGURATION",
      `Invalid Stripe environment configuration: STRIPE_PUBLISHABLE_KEY must match STRIPE_MODE=${stripeMode}; test and live keys must not be mixed.`,
    );
  }

  const successOverride = parsed.data.STRIPE_CHECKOUT_SUCCESS_URL;
  const cancelOverride = parsed.data.STRIPE_CHECKOUT_CANCEL_URL;

  // Localhost defaults are development/test conveniences only. A production
  // deployment must provide explicit, non-loopback return URLs.
  if (nodeEnv === "production" && (!successOverride || !cancelOverride)) {
    throw new AppError(
      500,
      "STRIPE_INVALID_CONFIGURATION",
      "Invalid Stripe environment configuration: STRIPE_CHECKOUT_SUCCESS_URL and STRIPE_CHECKOUT_CANCEL_URL are required in production.",
    );
  }

  const checkoutSuccessUrl = validateRedirectUrl(
    successOverride || DEFAULT_STRIPE_SUCCESS_URL,
    "STRIPE_CHECKOUT_SUCCESS_URL",
  );
  const checkoutCancelUrl = validateRedirectUrl(
    cancelOverride || DEFAULT_STRIPE_CANCEL_URL,
    "STRIPE_CHECKOUT_CANCEL_URL",
  );

  if (nodeEnv === "production") {
    for (const [value, name] of [
      [checkoutSuccessUrl, "STRIPE_CHECKOUT_SUCCESS_URL"],
      [checkoutCancelUrl, "STRIPE_CHECKOUT_CANCEL_URL"],
    ] as const) {
      if (isLoopbackRedirect(value)) {
        throw new AppError(
          500,
          "STRIPE_INVALID_CONFIGURATION",
          `Invalid Stripe environment configuration: ${name} must not use localhost or a loopback address in production.`,
        );
      }
    }
  }

  return Object.freeze({
    secretKey: parsed.data.STRIPE_SECRET_KEY,
    webhookSecret: parsed.data.STRIPE_WEBHOOK_SECRET,
    ...(parsed.data.STRIPE_PUBLISHABLE_KEY
      ? { publishableKey: parsed.data.STRIPE_PUBLISHABLE_KEY }
      : {}),
    checkoutSuccessUrl,
    checkoutCancelUrl,
  });
}
