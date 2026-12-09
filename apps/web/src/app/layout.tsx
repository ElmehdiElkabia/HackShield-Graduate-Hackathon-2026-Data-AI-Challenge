import { Shell } from "@/components/layout/shell";
import { getCurrentUser } from "@/lib/auth/server";
import type { Metadata } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import "./globals.css";
import "@/features/workspace/kit/kit.css";

export const metadata: Metadata = {
  title: "VeriClaim | Claims workspace",
  description:
    "Insurance intelligence. Transparent decisions. Verifiable evidence.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  // Not awaited: the shell reads it behind Suspense. Only the narrow user shape reaches the client.
  const user = getCurrentUser();
  return (
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <Shell user={user}>{children}</Shell>
      </body>
    </html>
  );
}
