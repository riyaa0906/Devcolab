import type { AuthErrorCode, AuthErrorResponse } from "@devcolab/shared-types";
import type { ErrorRequestHandler } from "express";

export class AuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export const unauthorized = () =>
  new AuthError(401, "UNAUTHORIZED", "Authentication required");
export const forbidden = () =>
  new AuthError(403, "FORBIDDEN", "Request forbidden");
export const unavailable = () =>
  new AuthError(
    503,
    "SERVICE_UNAVAILABLE",
    "Authentication temporarily unavailable",
  );

export const handleAuthError: ErrorRequestHandler = (
  error: unknown,
  _req,
  res,
  next,
) => {
  if (res.headersSent) {
    next(new Error("Response already started"));
    return;
  }
  let result: AuthError;
  if (error instanceof AuthError) result = error;
  else if (
    error instanceof Error &&
    "type" in error &&
    error.type === "entity.too.large"
  ) {
    result = new AuthError(413, "BODY_TOO_LARGE", "Request body too large");
  } else if (
    error instanceof Error &&
    "status" in error &&
    [400, 415].includes(Number(error.status))
  ) {
    result = new AuthError(400, "INVALID_REQUEST", "Invalid request body");
  } else {
    console.error("Unexpected authentication error");
    result = new AuthError(500, "INTERNAL_ERROR", "Unexpected server error");
  }
  const body: AuthErrorResponse = {
    error: { code: result.code, message: result.message },
  };
  res.status(result.status).json(body);
};
