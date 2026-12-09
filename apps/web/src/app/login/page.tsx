import { Suspense } from "react";
import { redirect } from "next/navigation";
import { LoginForm } from "@/features/auth/login-form";
import { getCurrentUser } from "@/lib/auth/server";
import { safeReturnTo } from "@/lib/auth/redirect";

export default function Page({ searchParams }: PageProps<"/login">) {
  return (
    <Suspense fallback={null}>
      <Login searchParams={searchParams} />
    </Suspense>
  );
}

async function Login({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const params = await searchParams;
  const returnTo = safeReturnTo(params.returnTo);
  if (await getCurrentUser()) redirect(returnTo);
  const notice = params.signedOut === "1" ? "You have been signed out." : params.returnTo ? "Sign in to continue." : undefined;
  return <LoginForm returnTo={returnTo} notice={notice} />;
}
