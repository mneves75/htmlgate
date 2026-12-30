/* First-party cookieless Dataflare bootstrap (/_glass). Zero cookies, zero localStorage, production origin only. */
(function () {
  "use strict";
  var ALLOWED_ORIGIN = "https://htmlgate.com";
  var GLASS_HOST = "/_glass";
  var PROJECT_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
  if (typeof location === "undefined" || location.origin !== ALLOWED_ORIGIN) return;
  var script = typeof document !== "undefined" ? document.currentScript : null;
  if (!script) return;
  var project = script.getAttribute("data-project") || "";
  var host = script.getAttribute("data-host") || "";
  var persistence = script.getAttribute("data-persistence") || "";
  if (project !== "htmlgate" || !PROJECT_PATTERN.test(project) || host !== GLASS_HOST || persistence !== "cookieless") return;

  function isGlassUrl(input) {
    try {
      var raw =
        typeof input === "string"
          ? input
          : input && typeof input.url === "string"
            ? input.url
            : typeof URL !== "undefined" && input instanceof URL
              ? input.href
              : "";
      if (!raw) return false;
      var parsed = new URL(raw, location.href);
      return (
        parsed.origin === ALLOWED_ORIGIN &&
        (parsed.pathname === GLASS_HOST || parsed.pathname.indexOf(GLASS_HOST + "/") === 0)
      );
    } catch (_error) {
      return false;
    }
  }

  var origFetch =
    typeof window !== "undefined" && typeof window.fetch === "function"
      ? window.fetch.bind(window)
      : null;
  if (origFetch && !window.fetch.__hgGlass) {
    var guardedFetch = function (input, init) {
      if (isGlassUrl(input)) {
        var next = {};
        if (init && typeof init === "object") {
          for (var key in init) {
            if (Object.prototype.hasOwnProperty.call(init, key)) next[key] = init[key];
          }
        }
        next.referrerPolicy = "no-referrer";
        next.keepalive = true;
        return origFetch(input, next);
      }
      return origFetch(input, init);
    };
    guardedFetch.__hgGlass = true;
    window.fetch = guardedFetch;
  }

  if (
    typeof navigator !== "undefined" &&
    typeof navigator.sendBeacon === "function" &&
    origFetch &&
    !navigator.sendBeacon.__hgGlass
  ) {
    var origBeacon = navigator.sendBeacon.bind(navigator);
    var guardedBeacon = function (url, data) {
      if (isGlassUrl(url)) {
        try {
          var pending = origFetch(url, {
            method: "POST",
            body: data,
            keepalive: true,
            referrerPolicy: "no-referrer",
          });
          if (pending && typeof pending.catch === "function") pending.catch(function () {});
          return true;
        } catch (_error) {
          return false;
        }
      }
      return origBeacon(url, data);
    };
    guardedBeacon.__hgGlass = true;
    try {
      navigator.sendBeacon = guardedBeacon;
    } catch (_error) {}
  }

  function cleanUrl(raw) {
    if (typeof raw !== "string" || !raw) return null;
    try {
      var parsed = new URL(raw, location.href);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      parsed.search = "";
      parsed.hash = "";
      return parsed.href;
    } catch (_error) {
      return null;
    }
  }

  function cleanReferrer(raw) {
    if (typeof raw !== "string" || !raw) return null;
    try {
      var parsed = new URL(raw, location.href);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      if (parsed.origin === location.origin) {
        parsed.search = "";
        parsed.hash = "";
        return parsed.href;
      }
      return parsed.origin;
    } catch (_error) {
      return null;
    }
  }

  function beforeSend(ev) {
    if (!ev || typeof ev !== "object") return null;
    ev.distinct_id = null;
    ev.user_id = null;
    ev.session_id = null;
    ev.url = cleanUrl(ev.url) || location.origin + location.pathname;
    ev.referrer = cleanReferrer(ev.referrer);
    if (ev.props && typeof ev.props.source === "string") {
      ev.props.source = cleanUrl(ev.props.source) || "";
    }
    return ev;
  }

  if (typeof window === "undefined" || !window.glass || typeof window.glass.init !== "function") return;
  window.glass.init({
    host: host,
    project: project,
    persistence: "cookieless",
    replay: false,
    flags: false,
    autocapture: { pageviews: true, clicks: false, errors: true, webVitals: true },
    beforeSend: beforeSend,
  });
})();
