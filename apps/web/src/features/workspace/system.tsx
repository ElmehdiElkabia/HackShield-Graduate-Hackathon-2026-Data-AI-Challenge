"use client";
import Link from "next/link";
import { useState } from "react";
import { ShieldCheck, Eye, EyeOff } from "lucide-react";
import { Brand } from "@/components/layout/shell";
export function Login() {
  const [show, S] = useState(false),
    [status, T] = useState(""),
    [busy, B] = useState(false);
  return (
    <div className="login">
      <section>
        <Brand />
        <div>
          <ShieldCheck size={66} />
          <h1>Insurance intelligence.</h1>
          <p>Transparent decisions. Verifiable evidence.</p>
        </div>
      </section>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          B(true);
          await new Promise((r) => setTimeout(r, 200));
          T("Account sign-in is unavailable during this frontend preview.");
          B(false);
        }}
      >
        <h1>Welcome back</h1>
        <p>Sign in to your claims workspace.</p>
        <label>
          Email
          <input type="email" autoComplete="username" required />
        </label>
        <label>
          Password
          <input
            type={show ? "text" : "password"}
            autoComplete="current-password"
            required
          />
        </label>
        <button type="button" onClick={() => S(!show)}>
          {show ? <EyeOff size={16} /> : <Eye size={16} />}{" "}
          {show ? "Hide" : "Show"} password
        </button>
        <button className="primary" disabled={busy}>
          {busy ? "Checking…" : "Sign in"}
        </button>
        <p role="status">{status}</p>
        <Link href="/dashboard">Open development workspace</Link>
      </form>
    </div>
  );
}
