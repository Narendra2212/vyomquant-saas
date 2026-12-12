/**
 * src/analytics/PageViewTracker.jsx — one GA4 `page_view` per React Router navigation.
 *
 * WHY A COMPONENT RATHER THAN A LISTENER IN bootstrap.js
 * =====================================================
 * `useLocation()` is the router's own notion of the current route and can only be read
 * from a component inside `BrowserRouter`. Subscribing to `popstate` from bootstrap.js
 * would miss every `pushState` navigation React Router performs — which is all of them
 * except the browser Back button.
 *
 * Renders `null`. It is mounted next to `<CookieConsent />` in `App.jsx`, outside
 * `<Routes>`, so it survives every navigation instead of remounting per route — a tracker
 * inside a route element would unmount and remount on each change, and its "initial view"
 * effect would fire every time.
 *
 * WHAT IT DOES NOT DECIDE
 * =======================
 * Whether tracking is allowed at all. `ga.sendPageView` re-checks consent, the desktop
 * shell and whether a real tag is loaded on every single call, so this component can stay
 * mounted unconditionally and never needs to know why a view was not sent.
 */

import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

import { onConsentChange } from '../legal/consent.js';
import { resetPageViewDedupe, sendPageView } from './ga.js';

export default function PageViewTracker() {
  const location = useLocation();

  /*
   * The current location, readable from the consent callback.
   *
   * That callback is registered once, so it would otherwise close over the location from
   * the render it was created in and report a stale route for a visitor who navigated a few
   * pages before accepting the banner. A ref is read at call time instead.
   */
  const locationRef = useRef(location);
  locationRef.current = location;

  /*
   * The initial view and every subsequent navigation, through one effect.
   *
   * There is no separate "first page view" path, deliberately: this effect runs on mount
   * as well as on change, and `sendPageView`'s de-duplication is what makes that safe.
   * React 18's StrictMode double-invokes effects in development (mount, unmount, mount),
   * so a mount-only emitter would double-count every dev session; the second call resolves
   * to the same `page_path` and is dropped.
   *
   * Keyed on `pathname` and `search` rather than the `location` object, which React Router
   * replaces on every navigation including same-URL ones (a repeated click on the current
   * nav item pushes a new entry with a fresh `key`). The hash is not a dependency because
   * it is never sent — `ga.buildPageViewParams` discards it — so a fragment-only change
   * must not produce an event.
   */
  useEffect(() => {
    sendPageView(locationRef.current);
  }, [location.pathname, location.search]);

  /*
   * Consent granted or withdrawn after the page has already loaded.
   *
   * GRANTED is the case the requirements call out: a visitor accepts the banner several
   * seconds into their visit, on a route they arrived at directly. The route-change effect
   * above has already run and sent nothing (no consent, no tag), and no navigation is
   * coming, so without this the view they are actually looking at would never be counted.
   *
   * ORDERING IS GUARANTEED, not hoped for. `consent.js` notifies subscribers in insertion
   * order, and bootstrap.js registers its listener at module-evaluation time — before this
   * component can mount, because bootstrap.js is a separate module script that runs ahead
   * of main.jsx. So by the time this callback runs, bootstrap.js has already injected the
   * tag and called `markGaActive()`, and `sendPageView` finds a live tag.
   *
   * WITHDRAWN only clears the de-duplication key. It does not neutralise `gtag` — that is
   * `consent.js`'s job and bootstrap.js's listener already does it. Clearing the key is
   * what lets a visitor who turns analytics back on, on the same page, be counted again
   * rather than being permanently suppressed as a duplicate of their pre-withdrawal view.
   */
  useEffect(
    () =>
      onConsentChange((state) => {
        if (state === 'granted') {
          sendPageView(locationRef.current);
        } else {
          resetPageViewDedupe();
        }
      }),
    [],
  );

  return null;
}
