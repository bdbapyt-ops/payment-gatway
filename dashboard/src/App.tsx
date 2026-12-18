import { useEffect, useState } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { api } from "./api";
import { AuthForm, useAuth } from "./auth";
import Dashboard from "./Dashboard";
import Checkout from "./Checkout";

function ProtectedDashboard() {
  const { user, ready } = useAuth();
  const location = useLocation();
  const [bootstrapped, setBootstrapped] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    if (!user) return;
    setBootstrapped(false);
    setError("");
    api.bootstrap()
      .then(() => {
        if (active) setBootstrapped(true);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Could not initialize dashboard.");
      });
    return () => {
      active = false;
    };
  }, [user]);

  if (!ready) return <main className="center-state" role="status">Checking your session…</main>;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (error) {
    return (
      <main className="center-state">
        <section className="state-card">
          <h1>Could not load your dashboard</h1>
          <p role="alert">{error}</p>
          <button className="button primary" onClick={() => window.location.reload()}>Retry</button>
        </section>
      </main>
    );
  }
  if (!bootstrapped) return <main className="center-state" role="status">Preparing your dashboard…</main>;
  return <Dashboard />;
}

function LoginRoute() {
  const { user, ready } = useAuth();
  if (!ready) return <main className="center-state" role="status">Checking your session…</main>;
  return user ? <Navigate to="/" replace /> : <AuthForm />;
}

function NotFound() {
  return (
    <main className="center-state">
      <section className="state-card">
        <h1>Page not found</h1>
        <p>The address may be incorrect or the page may have moved.</p>
        <Link className="button primary" to="/">Go to dashboard</Link>
      </section>
    </main>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginRoute />} />
      <Route path="/checkout/:paymentId" element={<Checkout />} />
      <Route path="/*" element={<ProtectedDashboard />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
