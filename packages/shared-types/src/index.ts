export interface HealthResponse<Service extends string = string> {
  status: "ok";
  service: Service;
}

export interface ReviewJobPayload {
  reviewId: string;
}

export interface ReadinessResponse {
  status: "ready" | "unavailable";
  service: "collab-server";
  checks: {
    postgres: "up" | "down";
    redis: "up" | "down";
  };
}

export interface RegisterRequest {
  email: string;
  displayName: string;
  password: string;
}

export type LoginRequest = Pick<RegisterRequest, "email" | "password">;

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
}

export interface AuthProfileResponse {
  user: PublicUser;
}

export type AuthErrorCode =
  | "INVALID_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "EMAIL_IN_USE"
  | "RATE_LIMITED"
  | "BODY_TOO_LARGE"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL_ERROR"
  | "NOT_FOUND"
  | "CONFLICT"
  | "REVISION_CONFLICT"
  | "INVALID_LIFECYCLE"
  | "RESOURCE_LIMIT";

export interface AuthErrorResponse {
  error: { code: AuthErrorCode; message: string };
}

export type * from "./core.js";

export type ApiErrorResponse = AuthErrorResponse;
export type * from "./realtime.js";

export type * from "./ai-review.js";
