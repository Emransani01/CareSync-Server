// Keep the historical import path available to application and test callers.
// This file intentionally does not import Express so Vercel detects server.ts
// as the Express Function entrypoint instead of this app factory module.
export { app, createApp } from "./application.js";
export type { CreateAppOptions } from "./application.js";
