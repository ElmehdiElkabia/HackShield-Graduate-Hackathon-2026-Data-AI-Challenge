"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { AlertCircle, Eye, EyeOff, Loader2, LockKeyhole, ShieldCheck } from "lucide-react";
import { Brand } from "@/components/layout/shell";
import { login, type LoginResult } from "@/app/login/actions";

const schema = z.object({
  email: z.string().trim().min(1, "Enter your work email.").pipe(z.email("Enter a valid email address.")),
  password: z.string().min(1, "Enter your password."),
});
type Values = z.infer<typeof schema>;

/** Generic by design: the message never says whether the email exists. */
const messages: Record<Exclude<LoginResult, { ok: true }>["error"], string> = {
  invalid: "The email or password is incorrect.",
  disabled: "This account has been deactivated. Contact an administrator.",
  throttled: "Too many sign-in attempts. Wait 60 seconds, then try again.",
  unavailable: "Sign-in is temporarily unavailable. Try again shortly.",
};

export function LoginForm({ returnTo, notice }: { returnTo: string; notice?: string }) {
  const router = useRouter();
  const [show, setShow] = useState(false),
    [error, setError] = useState<string | null>(null),
    [pending, start] = useTransition();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { email: "", password: "" } });

  const submit = handleSubmit((values) =>
    start(async () => {
      setError(null);
      const result = await login({ ...values, returnTo });
      if (result.ok) {
        router.replace(result.to);
        router.refresh();
      } else setError(messages[result.error]);
    }),
  );

  return (
    <div className="login">
      <section>
        <Brand />
        <div>
          <ShieldCheck size={66} aria-hidden />
          <h1>Insurance intelligence.</h1>
          <p>Transparent decisions. Verifiable evidence.</p>
        </div>
      </section>
      <form onSubmit={submit} noValidate aria-describedby={error ? "login-error" : undefined} className="vc-loginform">
        <h1>Welcome back</h1>
        <p>Sign in to your claims workspace.</p>
        {notice && !error && (
          <div className="vc-notice is-accent" role="status">
            {notice}
          </div>
        )}
        {error && (
          <div className="vc-notice is-risk" role="alert" id="login-error">
            <AlertCircle size={16} aria-hidden /> <span>{error}</span>
          </div>
        )}
        <div className={"vc-field" + (errors.email ? " has-error" : "")}>
          <label htmlFor="login-email">Email</label>
          <input
            id="login-email"
            type="email"
            autoComplete="username"
            inputMode="email"
            aria-invalid={!!errors.email}
            aria-describedby={errors.email ? "login-email-error" : undefined}
            {...register("email")}
          />
          {errors.email && <small id="login-email-error">{errors.email.message}</small>}
        </div>
        <div className={"vc-field" + (errors.password ? " has-error" : "")}>
          <label htmlFor="login-password">Password</label>
          <div className="vc-password">
            <input
              id="login-password"
              type={show ? "text" : "password"}
              autoComplete="current-password"
              aria-invalid={!!errors.password}
              aria-describedby={errors.password ? "login-password-error" : undefined}
              {...register("password")}
            />
            <button type="button" aria-label={show ? "Hide password" : "Show password"} aria-pressed={show} onClick={() => setShow(!show)}>
              {show ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
            </button>
          </div>
          {errors.password && <small id="login-password-error">{errors.password.message}</small>}
        </div>
        <button type="submit" className="vc-btn vc-btn-primary vc-loginsubmit" disabled={pending}>
          {pending ? <Loader2 size={16} className="vc-spin" aria-hidden /> : <LockKeyhole size={16} aria-hidden />}
          {pending ? "Signing in…" : "Sign in"}
        </button>
        <p className="vc-loginhelp">Access is limited to the VeriClaim administrator. There is no self-registration.</p>
      </form>
    </div>
  );
}
