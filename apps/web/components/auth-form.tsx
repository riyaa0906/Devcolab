"use client";
import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRight, Eye, EyeOff, GitPullRequest } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { ApiError, request } from "../lib/api";
import { errorText, safeReturn, useAuth } from "../lib/auth";
import { Brand } from "./ui";

const passwordSchema = z
  .string()
  .refine(
    (value) =>
      Array.from(value).length >= 15 &&
      new TextEncoder().encode(value).length <= 1024,
    "Use at least 15 characters and at most 1,024 UTF-8 bytes.",
  );
export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .pipe(z.email("Enter a valid email.")),
  password: passwordSchema,
});
export const registerSchema = loginSchema.extend({
  displayName: z.string().trim().min(1, "Enter a display name.").max(80),
});
type Fields = { email: string; password: string; displayName?: string };

export function AuthForm({ registering = false }: { registering?: boolean }) {
  const auth = useAuth(),
    router = useRouter();
  const [show, setShow] = useState(false),
    [failure, setFailure] = useState("");
  const form = useForm<Fields>({
    resolver: zodResolver(registering ? registerSchema : loginSchema),
    defaultValues: { email: "", password: "", displayName: "" },
  });
  useEffect(() => {
    if (auth.user && !registering)
      router.replace(
        safeReturn(new URLSearchParams(window.location.search).get("next")),
      );
  }, [auth.user, registering, router]);
  async function submit(values: Fields) {
    setFailure("");
    try {
      if (registering) {
        await request("/auth/register", {
          method: "POST",
          body: JSON.stringify(values),
        });
        router.replace("/login?registered=1");
      } else {
        await auth.login({ email: values.email, password: values.password });
        router.replace(
          safeReturn(new URLSearchParams(window.location.search).get("next")),
        );
      }
    } catch (error) {
      setFailure(
        !registering && error instanceof ApiError && error.status === 401
          ? "Invalid email or password."
          : errorText(error),
      );
    }
  }
  return (
    <div className="auth-page">
      <header>
        <Brand />
        <Link href={registering ? "/login" : "/register"}>
          {registering ? "Sign in" : "Create account"}
        </Link>
      </header>
      <main className="auth-grid">
        <div className="auth-aside">
          <GitPullRequest size={25} />
          <h2>Review with context.</h2>
          <p>
            Keep source, decisions and review history together in a shared
            workspace.
          </p>
        </div>
        <section className="auth-card">
          <h1>{registering ? "Create an account" : "Sign in to DevColab"}</h1>
          <p className="muted">
            {registering
              ? "Create your profile to start a review."
              : "Open your review workspace."}
          </p>
          <form onSubmit={form.handleSubmit(submit)} noValidate>
            {registering && (
              <label>
                Display name
                <input autoComplete="name" {...form.register("displayName")} />
                <small>{form.formState.errors.displayName?.message}</small>
              </label>
            )}
            <label>
              Email address
              <input
                type="email"
                autoComplete="email"
                {...form.register("email")}
              />
              <small>{form.formState.errors.email?.message}</small>
            </label>
            <label>
              Password
              <span className="password">
                <input
                  type={show ? "text" : "password"}
                  autoComplete={
                    registering ? "new-password" : "current-password"
                  }
                  {...form.register("password")}
                />
                <button
                  type="button"
                  className="icon"
                  aria-label={show ? "Hide password" : "Show password"}
                  onClick={() => setShow(!show)}
                >
                  {show ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </span>
              <small>{form.formState.errors.password?.message}</small>
            </label>
            {failure && (
              <p className="notice error" role="alert">
                {failure}
              </p>
            )}
            <button className="primary" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting
                ? "Working…"
                : registering
                  ? "Create account"
                  : "Sign in"}{" "}
              <ArrowRight size={16} />
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
