/**
 * NotFound — what an address the app does not know renders.
 *
 * Both catch-alls used to REDIRECT: an unknown public address went to the landing page and an
 * unknown `/app/...` address went to the Dashboard, with nothing saying why. A mistyped or stale
 * link therefore looked like the site ignoring the click, and a visitor could not tell a typo
 * from a page that had been removed. This says what happened, shows the address that was asked
 * for, and offers the one or two places worth going next.
 *
 * Two variants:
 *   * `public` — a full page outside the app shell (no sidebar), linking home and to sign-in.
 *   * `app`    — rendered INSIDE the app shell, so the sidebar stays and the trader is still
 *                where they were; it links back to the Dashboard.
 *
 * The SPA is served as `index.html` for every path, so the HTTP status is 200 either way; this
 * is the screen, not the status code.
 */
import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft, Compass, Home } from 'lucide-react';

// BRAND-01 — rendered on the PUBLIC variant only. See its call site.
import VyomQuantLogo from '../components/brand/VyomQuantLogo';

export default function NotFound({ variant = 'public' }) {
  const { pathname } = useLocation();
  const inApp = variant === 'app';

  const body = (
    <div
      data-page="not-found"
      className="mx-auto flex max-w-lg flex-col items-center px-6 text-center"
    >
      {/* BRAND-01 — THE MARK IS ON THE PUBLIC VARIANT AND NOT THE `app` ONE.
          The `app` variant renders inside the shell, so the sidebar's brand block is already
          on screen roughly 200px to the left; a second mark in the content column would be the
          same logo twice in one viewport. The public variant has no chrome at all — it is a
          bare card on the canvas — and it is where a visitor who followed a stale external
          link lands, which is the one case where the page has to say whose site this is. */}
      {inApp ? null : <VyomQuantLogo height={40} className="mb-6" />}
      <div className="mb-6 flex h-14 w-14 items-center justify-center rounded-full bg-brand-wash">
        <Compass className="h-7 w-7 text-brand" aria-hidden="true" />
      </div>
      <p className="mb-2 text-sm font-semibold text-brand">404</p>
      <h1 className="mb-3 text-3xl font-black tracking-tight text-content-primary sm:text-4xl">
        Page not found
      </h1>
      <p className="mb-2 text-base text-content-secondary">
        There is no page at this address. It may have been mistyped, or the page may have moved.
      </p>
      <p className="mb-8 max-w-full truncate rounded-md border border-line-default bg-surface-raised px-3 py-1.5 font-mono text-sm text-content-secondary">
        {pathname}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        {inApp ? (
          <Link
            to="/app/dashboard"
            className="inline-flex items-center gap-2 rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-content-inverse transition-opacity hover:opacity-90"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to the Dashboard
          </Link>
        ) : (
          <>
            <Link
              to="/"
              className="inline-flex items-center gap-2 rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-content-inverse transition-opacity hover:opacity-90"
            >
              <Home className="h-4 w-4" aria-hidden="true" />
              Go to the home page
            </Link>
            <Link
              to="/signin"
              className="inline-flex items-center gap-2 rounded-lg border border-line-default px-5 py-2.5 text-sm font-semibold text-content-primary transition-colors hover:bg-surface-raised"
            >
              Sign in
            </Link>
          </>
        )}
      </div>
    </div>
  );

  if (inApp) {
    return <div className="flex min-h-full items-center justify-center py-24">{body}</div>;
  }
  return (
    <main
      id="main-content"
      className="flex min-h-screen items-center justify-center bg-surface-canvas py-16"
    >
      {body}
    </main>
  );
}
