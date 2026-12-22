import { randomBytes } from "node:crypto";

function ensureEnv(name: string, value: string): void {
  if (!process.env[name]) {
    process.env[name] = value;
  }
}

// Generate ephemeral test-only secrets at runtime; no real credentials or
// hardcoded secrets exist in the repository.
ensureEnv("NODE_ENV", "test");
ensureEnv("JWT_ACCESS_SECRET", randomBytes(48).toString("base64url"));
ensureEnv("AUTH_COOKIE_SECRET", randomBytes(48).toString("base64url"));
ensureEnv("CORS_ORIGINS", "http://localhost:3000,http://localhost:5173");
ensureEnv("STRIPE_SECRET_KEY", "sk_test_caresync_test_only");
ensureEnv("STRIPE_WEBHOOK_SECRET", "whsec_caresync_test_only");
ensureEnv("STRIPE_PUBLISHABLE_KEY", "pk_test_caresync_test_only");
