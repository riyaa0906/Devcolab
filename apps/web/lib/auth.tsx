"use client";

import type {
  AuthProfileResponse,
  LoginRequest,
  PublicUser,
} from "@devcolab/shared-types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useRef,
  type ReactNode,
} from "react";
import { Toaster, toast } from "sonner";
import { ApiError, browserLock, createApi, request } from "./api";

type Auth = {
  user: PublicUser | null;
  loading: boolean;
  error: Error | null;
  api: ReturnType<typeof createApi>["api"];
  login(input: LoginRequest): Promise<void>;
  logout(all?: boolean): Promise<void>;
  reload(): Promise<void>;
  light: boolean;
  toggleTheme(): void;
};
const context = createContext<Auth | null>(null);
const channelName = "devcolab-auth-events";
export function Providers({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [light, setLight] = useState(false);
  const [query] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 20_000,
            refetchOnWindowFocus: false,
            retry: (count, error) =>
              count < 1 && error instanceof ApiError && error.status === 503,
          },
          mutations: { retry: false },
        },
      }),
  );
  const [client] = useState(() =>
    createApi(request, browserLock, () => {
      query.clear();
      setUser(null);
    }),
  );
  const events = useRef({
    channel: null as BroadcastChannel | null,
    epoch: 0,
  });

  function clear() {
    events.current.epoch++;
    client.reset();
    query.clear();
    setUser(null);
    setError(null);
  }

  async function reload() {
    const epoch = events.current.epoch;
    setLoading(true);
    setError(null);
    try {
      const result = await client.api<AuthProfileResponse>("/auth/me");
      if (epoch === events.current.epoch) setUser(result.user);
    } catch (error) {
      if (
        epoch === events.current.epoch &&
        !(error instanceof ApiError && error.status === 401)
      )
        setError(
          error instanceof Error ? error : new Error("Session unavailable"),
        );
    } finally {
      if (epoch === events.current.epoch) setLoading(false);
    }
  }

  useEffect(() => {
    const channelState = events.current;
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(channelName);
      channelState.channel = channel;
      channel.onmessage = ({ data }) => {
        if (data !== "login" && data !== "logout") return;
        clear();
        if (data === "login") void reload();
        else setLoading(false);
      };
    }
    const time = window.setTimeout(() => {
      try {
        setLight(localStorage.getItem("devcolab-theme") === "light");
      } catch {}
      void reload();
    }, 0);
    return () => {
      window.clearTimeout(time);
      channelState.channel?.close();
      channelState.channel = null;
    };
    // The API client and channel state are stable for the mounted provider.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = light ? "light" : "dark";
  }, [light]);

  async function login(input: LoginRequest) {
    const { user } = await browserLock(() =>
      request<AuthProfileResponse>("/auth/login", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    );
    clear();
    setUser(user);
    setLoading(false);
    events.current.channel?.postMessage("login");
  }
  async function logout(all = false) {
    if (all) await client.api<AuthProfileResponse>("/auth/me");
    await browserLock(() =>
      request<void>(all ? "/auth/logout-all" : "/auth/logout", {
        method: "POST",
      }),
    );
    clear();
    setLoading(false);
    events.current.channel?.postMessage("logout");
  }
  return (
    <QueryClientProvider client={query}>
      <context.Provider
        value={{
          user,
          loading,
          error,
          api: client.api,
          reload,
          login,
          logout,
          light,
          toggleTheme() {
            setLight(!light);
            try {
              localStorage.setItem("devcolab-theme", !light ? "light" : "dark");
            } catch {
              toast.info("Theme changed for this tab.");
            }
          },
        }}
      >
        {children}
        <Toaster
          theme={light ? "light" : "dark"}
          richColors
          position="bottom-right"
        />
      </context.Provider>
    </QueryClientProvider>
  );
}

export function useAuth() {
  const auth = useContext(context);
  if (!auth) throw new Error("Missing auth provider");
  return auth;
}

export function errorText(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === "EMAIL_IN_USE")
      return "That email is already registered. Sign in to continue.";
    if (error.code === "REVISION_CONFLICT")
      return "A newer revision is available. Review it before saving.";
    if (error.code === "INVALID_LIFECYCLE")
      return "This session or file is read-only.";
    if (error.code === "RESOURCE_LIMIT")
      return "This workspace has reached its resource limit.";
    if (error.code === "CONFLICT")
      return "That name or membership already exists.";
    if (error.status === 429 && error.retryAfter !== undefined)
      return `Too many requests. Try again in ${error.retryAfter} seconds.`;
    return error.message;
  }
  return "Something went wrong. Try again.";
}

export function safeReturn(value: string | null) {
  return value &&
    /^\/(?:dashboard|sessions\/[a-f0-9-]{36})(?:\?[^#]*)?$/.test(value)
    ? value
    : "/dashboard";
}
