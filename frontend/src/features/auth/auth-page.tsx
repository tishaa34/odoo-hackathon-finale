import { useState } from "react";
import { Link, useLocation, useNavigate, Navigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  ArrowRight,
  CheckCircle2,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import { authApi, customerPortalApi } from "@/services";
import { useAuth } from "@/stores/auth";
import { errorMessage, queryClient } from "@/lib/api";
import { Brand } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/shared";
const schema = z.object({
  name: z.string().optional(),
  email: z.email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password or access token."),
});
export default function AuthPage() {
  const location = useLocation();
  const signup = location.pathname === "/signup";
  const forgot = location.pathname === "/forgot-password";
  const [customer, setCustomer] = useState(false);
  const [error, setError] = useState("");
  const navigate = useNavigate();
  const user = useAuth((s) => s.user);
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { name: "", email: "", password: "" },
  });
  if (user)
    return (
      <Navigate
        replace
        to={user.role === "CUSTOMER" ? "/portal" : "/dashboard"}
      />
    );
  const submit = form.handleSubmit(async (values) => {
    setError("");
    try {
      queryClient.clear();
      if (customer) {
        const result = await customerPortalApi.login({
          email: values.email,
          token: values.password,
        });
        useAuth
          .getState()
          .setSession(result.token.accessToken, {
            ...result.customer,
            role: "CUSTOMER",
            permissions: [],
          });
        navigate("/portal");
      } else {
        if (signup && (!values.name?.trim() || values.password.length < 12)) {
          setError(
            "Enter your name and a password with at least 12 characters, including uppercase, lowercase, and a number.",
          );
          return;
        }
        const result = signup
          ? await authApi.signup({
              name: values.name ?? "",
              email: values.email,
              password: values.password,
            })
          : await authApi.login(values);
        useAuth
          .getState()
          .setSession(result.token.accessToken, {
            ...result.user,
            permissions: [],
          });
        try {
          const verified = await authApi.me();
          useAuth.getState().setSession(result.token.accessToken, verified);
        } catch (e) {
          useAuth.getState().clear();
          throw e;
        }
        navigate("/dashboard");
      }
    } catch (e) {
      setError(errorMessage(e));
    }
  });
  return (
    <div className="auth-page">
      <section className="auth-story">
        <Brand />
        <div className="auth-story-content">
          <span className="eyebrow">THE CONNECTED SALES WORKSPACE</span>
          <h1>
            From first quote.
            <br />
            To lasting business.
          </h1>
          <p>
            Bring your sales, approvals, fulfillment, and billing together. Move
            every deal forward with confidence.
          </p>
          <div className="auth-feature">
            <ShieldCheck />
            <div>
              <strong>Clarity at every decision</strong>
              <span>Visible discount policies and guided approvals.</span>
            </div>
          </div>
          <div className="auth-feature">
            <TrendingUp />
            <div>
              <strong>A healthier sales pipeline</strong>
              <span>Spot the risks. Focus on the opportunities.</span>
            </div>
          </div>
          <div className="auth-flow">
            <span>Quotation</span>
            <ArrowRight size={14} />
            <span>Approval</span>
            <ArrowRight size={14} />
            <span>Fulfillment</span>
            <ArrowRight size={14} />
            <CheckCircle2 size={19} />
          </div>
        </div>
        <p className="auth-copyright">
          DealFlow360 · Built for the whole sales journey
        </p>
      </section>
      <section className="auth-form-area">
        <div className="auth-form">
          <span className="eyebrow">DEALFLOW360</span>
          <h1>
            {forgot
              ? "Reset your password"
              : signup
                ? "Create your account"
                : "Welcome back"}
          </h1>
          <p className="muted">
            {forgot
              ? "Get help accessing your workspace."
              : signup
                ? "Start working together on better deals."
                : "Sign in to your sales workspace."}
          </p>
          {forgot ? (
            <>
              <Notice>
                Password recovery is managed by your workspace administrator.
                Contact them to restore access to your account.
              </Notice>
              <Link className="text-link" to="/login">
                Back to sign in
              </Link>
            </>
          ) : (
            <>
              {!signup && (
                <div className="segmented">
                  <button
                    className={!customer ? "selected" : ""}
                    onClick={() => setCustomer(false)}
                  >
                    Internal team
                  </button>
                  <button
                    className={customer ? "selected" : ""}
                    onClick={() => setCustomer(true)}
                  >
                    Customer portal
                  </button>
                </div>
              )}
              <form onSubmit={submit}>
                {signup && (
                  <label className="field">
                    Full name
                    <input
                      autoComplete="name"
                      required
                      {...form.register("name")}
                    />
                  </label>
                )}
                <label className="field">
                  Email address
                  <input
                    type="email"
                    autoComplete="email"
                    placeholder="you@company.com"
                    {...form.register("email")}
                  />
                  {form.formState.errors.email && (
                    <span className="field-error">
                      {form.formState.errors.email.message}
                    </span>
                  )}
                </label>
                <label className="field">
                  {customer ? "One-time access token" : "Password"}
                  <input
                    type="password"
                    autoComplete={
                      signup
                        ? "new-password"
                        : customer
                          ? "off"
                          : "current-password"
                    }
                    {...form.register("password")}
                  />
                  {form.formState.errors.password && (
                    <span className="field-error">
                      {form.formState.errors.password.message}
                    </span>
                  )}
                </label>
                {customer && (
                  <p className="muted">
                    Use the one-time token provided by your account
                    representative.
                  </p>
                )}
                {signup && (
                  <p className="muted">
                    Use at least 12 characters with uppercase, lowercase, and a
                    number.
                  </p>
                )}
                {error && (
                  <p className="form-error" role="alert">
                    {error}
                  </p>
                )}
                {!signup && !customer && (
                  <Link className="forgot-link" to="/forgot-password">
                    Forgot password?
                  </Link>
                )}
                <Button
                  className="full-width"
                  type="submit"
                  disabled={form.formState.isSubmitting}
                >
                  {form.formState.isSubmitting
                    ? "Signing in…"
                    : signup
                      ? "Create account"
                      : "Sign in"}
                  <ArrowRight size={17} />
                </Button>
              </form>
              <p className="auth-switch">
                {signup ? "Already have an account?" : "New to DealFlow360?"}{" "}
                <Link to={signup ? "/login" : "/signup"}>
                  {signup ? "Sign in" : "Create an account"}
                </Link>
              </p>
            </>
          )}
          <div className="auth-security">
            <ShieldCheck size={15} />
            Secure access to your workspace
          </div>
        </div>
      </section>
    </div>
  );
}
