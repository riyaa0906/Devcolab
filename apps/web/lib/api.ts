import type { AuthProfileResponse } from "@devcolab/shared-types";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
}

export function apiOrigin(
  value = process.env.NEXT_PUBLIC_COLLAB_ORIGIN ?? "http://127.0.0.1:4000",
) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.origin !== value)
    throw new Error("Invalid API origin");
  return url.origin;
}

export async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const method = options.method ?? "GET";
  const headers = new Headers(options.headers);
  if (options.body) headers.set("Content-Type", "application/json");
  if (!["GET", "HEAD", "OPTIONS"].includes(method))
    headers.set("X-DevColab-CSRF", "1");
  let response: Response;
  try {
    response = await fetch(`${apiOrigin()}/api${path}`, {
      ...options,
      headers,
      credentials: "include",
      cache: "no-store",
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiError(
      503,
      "SERVICE_UNAVAILABLE",
      "Cannot reach DevColab. Check your connection and try again.",
    );
  }
  if (response.status === 204) return undefined as T;
  const payload = await response.json().catch(() => undefined);
  if (!response.ok) {
    const retry = response.headers.get("Retry-After");
    const code =
      typeof payload?.error?.code === "string"
        ? payload.error.code
        : "REQUEST_FAILED";
    const safe: Record<number, string> = {
      400: "Check the fields and try again.",
      401: "Your session is unavailable.",
      403: "You do not have access to this action.",
      404: "This resource could not be found.",
      409: "This operation conflicts with the current state.",
      413: "The submitted content exceeds the size limit.",
      429: "Too many requests. Try again shortly.",
      503: "DevColab is temporarily unavailable.",
    };
    throw new ApiError(
      response.status,
      code,
      safe[response.status] ?? "The request could not be completed.",
      retry && /^\d+$/.test(retry) ? Number(retry) : undefined,
    );
  }
  return payload as T;
}

type Lock = <T>(run: () => Promise<T>) => Promise<T>;

export const browserLock: Lock = async (run) =>
  typeof navigator !== "undefined" && navigator.locks
    ? navigator.locks.request("devcolab-auth", run)
    : run();

export function createApi(
  raw = request,
  lock = browserLock,
  expired = () => {},
) {
  let flight: Promise<void> | undefined;
  let generation = 0;
  function reset() {
    generation++;
    flight = undefined;
  }
  function refresh() {
    if (!flight) {
      const epoch = generation;
      const operation = lock(async () => {
        if (epoch !== generation)
          throw new DOMException("Session changed", "AbortError");
        try {
          await raw<AuthProfileResponse>("/auth/me");
        } catch (error) {
          if (!(error instanceof ApiError) || error.status !== 401) throw error;
          await raw<AuthProfileResponse>("/auth/refresh", { method: "POST" });
        }
      });
      flight = operation;
      void operation
        .finally(() => {
          if (flight === operation) flight = undefined;
        })
        .catch(() => {});
    }
    return flight;
  }
  async function api<T>(
    path: string,
    options: RequestInit = {},
    recover = true,
  ) {
    const epoch = generation;
    const verify = (result: T) => {
      if (epoch !== generation || options.signal?.aborted)
        throw new DOMException("Session changed", "AbortError");
      return result;
    };
    try {
      return verify(await raw<T>(path, options));
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        error.status !== 401 ||
        !recover ||
        options.signal?.aborted ||
        epoch !== generation
      )
        throw error;
      try {
        await refresh();
        if (epoch !== generation || options.signal?.aborted)
          throw new DOMException("Session changed", "AbortError");
        return verify(await raw<T>(path, options));
      } catch (failure) {
        if (
          epoch === generation &&
          failure instanceof ApiError &&
          failure.status === 401
        )
          expired();
        throw failure;
      }
    }
  }
  return { api, reset };
}

export function queryString(
  input: Record<string, string | number | undefined>,
) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(input))
    if (value !== undefined && value !== "") search.set(key, String(value));
  return search.size ? `?${search}` : "";
}
