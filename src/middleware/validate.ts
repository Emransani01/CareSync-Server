import type { RequestHandler } from "express";
import type { ZodType } from "zod";

import { parseWithZod } from "../utils/validation.js";

/**
 * Validates and replaces `request.body` with the parsed Zod result.
 * For route parameters or query strings, use `parseWithZod` in the route or
 * controller layer until a dedicated param/query convention is approved.
 */
export function validateBody<T>(schema: ZodType<T>): RequestHandler {
  return (request, _response, next) => {
    try {
      request.body = parseWithZod(schema, request.body);
      next();
    } catch (error) {
      next(error);
    }
  };
}
