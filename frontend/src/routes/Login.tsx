import { useState } from "react";
import { Icon } from "../components/Icon";
import { BrandLockup } from "../components/Shell";
import { Banner, Button } from "../components/ui";
import { signIn } from "../hooks/useAuth";
import { useTheme } from "../hooks/useTheme";

const AUTH_ERRORS: Record<string, string> = {
  not_allowed: "That account isn't on the access list. Ask an admin to add your address.",
  cancelled: "Sign-in was cancelled. Try again when you're ready.",
  state_mismatch: "That sign-in link expired or was opened in another tab. Start again.",
};
const GENERIC = "Sign-in didn't complete. Try again, and tell an admin if it keeps happening.";

/** Read `?authError=<code>` once, then drop it from the address bar. */
function takeAuthError(): string | null {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("authError");
  if (!code) return null;
  params.delete("authError");
  const rest = params.toString();
  window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""));
  return AUTH_ERRORS[code] ?? GENERIC;
}

/** Cartographic contour rings — the kit's backdrop motif, Login only. */
function Contour() {
  const rings = [0.18, 0.3, 0.42, 0.55, 0.68, 0.82, 0.97, 1.13];
  return (
    <div className="contour" aria-hidden="true">
      <svg viewBox="-100 -100 200 200" preserveAspectRatio="xMidYMid slice">
        {rings.map((r, i) => (
          <ellipse
            key={r}
            cx={6 * r}
            cy={-4 * r}
            rx={70 * r}
            ry={52 * r}
            transform={`rotate(${-12 + i * 4})`}
            fill="none"
            stroke={i === 0 ? "var(--mark)" : "currentColor"}
            strokeOpacity={i === 0 ? 0.45 : i % 3 === 0 ? 0.36 : 0.22}
            strokeWidth={i % 3 === 0 && i ? 1.1 : 0.9}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
    </div>
  );
}

export function Login() {
  const [theme, toggleTheme] = useTheme();
  const [error] = useState(takeAuthError);

  return (
    <div className="login-shell">
      <Contour />
      <button
        type="button"
        className="btn-quiet login-theme"
        onClick={toggleTheme}
        aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
      >
        <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
      </button>
      <main className="login-card">
        <BrandLockup large />
        <h1 className="login-title">
          Sign in to <em>Content Pulse.</em>
        </h1>
        <p className="login-sub">Plans, updates and analytics for the content team.</p>
        {error ? <Banner tone="error">{error}</Banner> : null}
        <Button variant="primary" onClick={signIn}>
          Continue with Google
        </Button>
      </main>
    </div>
  );
}
