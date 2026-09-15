"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useAppTheme } from "@/providers/AppThemeProvider";
import { MessageSquareText, Moon, ShieldCheck, Sun, Zap } from "lucide-react";
import { loginUser, registerUser } from "@/lib/api";
import { getErrorMessage } from "@/lib/errors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export default function Home() {
  const { resolvedTheme, setTheme } = useAppTheme();
  const [name, setName] = useState(""); const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const [loginEmail, setLoginEmail] = useState(""); const [loginPassword, setLoginPassword] = useState("");
  const loginMutation = useMutation({ mutationFn: loginUser, onSuccess: () => window.location.assign("/chat") });
  const registerMutation = useMutation({ mutationFn: registerUser, onSuccess: () => window.location.assign("/chat") });

  return (
    <main className="min-h-screen bg-background p-3 sm:p-6 lg:p-10">
      <div className="mx-auto flex min-h-[calc(100vh-1.5rem)] max-w-6xl overflow-hidden rounded-3xl border bg-card shadow-[0_24px_80px_rgba(15,23,42,0.10)] sm:min-h-[calc(100vh-3rem)] lg:min-h-[calc(100vh-5rem)]">
        <section className="relative hidden w-[46%] flex-col justify-between overflow-hidden border-r bg-[#123b38] p-10 text-white lg:flex">
          <div aria-hidden className="absolute inset-0 opacity-15 [background-image:linear-gradient(rgba(255,255,255,.18)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,.18)_1px,transparent_1px)] [background-size:44px_44px]" />
          <div className="relative flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white text-[#123b38]"><MessageSquareText className="h-5 w-5" /></span><span className="text-lg font-semibold tracking-tight">Nexus</span></div>
          <div className="relative max-w-md space-y-5"><p className="text-xs font-semibold uppercase tracking-[.18em] text-teal-200">Conversations that stay in sync</p><h1 className="text-4xl font-semibold leading-tight tracking-[-.035em]">A calmer place for the messages that matter.</h1><p className="max-w-sm text-base leading-7 text-teal-50/75">Direct and group conversations, responsive across devices and updated in real time.</p></div>
          <div className="relative grid grid-cols-2 gap-3 text-sm text-teal-50/80"><div className="flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 p-3"><Zap className="h-4 w-4 text-teal-200" /> Realtime updates</div><div className="flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 p-3"><ShieldCheck className="h-4 w-4 text-teal-200" /> Protected sessions</div></div>
        </section>

        <section className="flex flex-1 flex-col p-5 sm:p-10 lg:p-14">
          <div className="flex items-center justify-between lg:justify-end">
            <div className="flex items-center gap-2 lg:hidden"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-foreground"><MessageSquareText className="h-5 w-5" /></span><span className="font-semibold">Nexus</span></div>
            <Button variant="ghost" size="icon" className="h-11 w-11 rounded-xl" onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")} aria-label="Toggle theme">{resolvedTheme === "dark" ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}</Button>
          </div>
          <div className="mx-auto my-auto w-full max-w-md py-8">
            <div className="mb-8 space-y-2"><p className="text-sm font-medium text-primary">Welcome to Nexus</p><h2 className="text-3xl font-semibold tracking-[-.025em]">Continue your conversation</h2><p className="text-sm leading-6 text-muted-foreground">Sign in to your account or create one in a few steps.</p></div>
            <Tabs defaultValue="login" className="w-full">
              <TabsList className="grid h-12 w-full grid-cols-2 rounded-xl bg-muted p-1"><TabsTrigger value="login" className="h-10 rounded-lg">Login</TabsTrigger><TabsTrigger value="register" className="h-10 rounded-lg">Register</TabsTrigger></TabsList>
              <TabsContent value="login" className="mt-6"><form onSubmit={(e) => { e.preventDefault(); loginMutation.mutate({ email: loginEmail, password: loginPassword }); }} className="space-y-5">
                <Field id="login-email" label="Email address"><Input id="login-email" type="email" placeholder="you@example.com" value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)} required autoComplete="email" className="h-12 rounded-xl" /></Field>
                <Field id="login-password" label="Password"><Input id="login-password" type="password" placeholder="Enter your password" value={loginPassword} onChange={(e) => setLoginPassword(e.target.value)} required autoComplete="current-password" className="h-12 rounded-xl" /></Field>
                {loginMutation.isError && <ErrorNotice id="login-error" message={getErrorMessage(loginMutation.error, "Login failed. Please try again.")} />}
                <Button type="submit" className="h-12 w-full rounded-xl text-sm font-semibold" disabled={loginMutation.isPending}>{loginMutation.isPending ? "Logging in…" : "Sign In"}</Button>
              </form></TabsContent>
              <TabsContent value="register" className="mt-6"><form onSubmit={(e) => { e.preventDefault(); registerMutation.mutate({ name, email, password }); }} className="space-y-4">
                <Field id="register-name" label="Full name"><Input id="register-name" placeholder="Your full name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} autoComplete="name" className="h-12 rounded-xl" /></Field>
                <Field id="register-email" label="Email address"><Input id="register-email" type="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" className="h-12 rounded-xl" /></Field>
                <Field id="register-password" label="Password"><Input id="register-password" type="password" placeholder="Create a strong password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={12} maxLength={128} autoComplete="new-password" aria-describedby="password-requirements" className="h-12 rounded-xl" /><p id="password-requirements" className="mt-2 text-xs leading-5 text-muted-foreground">Use 12+ characters with uppercase, lowercase, number, and symbol.</p></Field>
                {registerMutation.isError && <ErrorNotice id="register-error" message={getErrorMessage(registerMutation.error, "Registration failed. Please try again.")} />}
                <Button type="submit" className="h-12 w-full rounded-xl text-sm font-semibold" disabled={registerMutation.isPending}>{registerMutation.isPending ? "Creating account…" : "Create Account"}</Button>
              </form></TabsContent>
            </Tabs>
          </div>
          <p className="text-center text-xs text-muted-foreground">Your session is protected using secure, server-managed cookies.</p>
        </section>
      </div>
    </main>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) { return <div className="space-y-2"><label htmlFor={id} className="text-sm font-medium">{label}</label>{children}</div>; }
function ErrorNotice({ id, message }: { id: string; message: string }) { return <p id={id} role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{message}</p>; }
