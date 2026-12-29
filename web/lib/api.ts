"use client";
import { ApiError, fromFailure, fromStatus } from "@/lib/errorsCore";
import { loginPath } from "@/lib/nextPath";

/** How long a page waits for its data before saying so. Changes (orders, settings) aren't cut off: they may still go through. */
const READ_MS = 45_000;

export async function api<T = any>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...opts } = init || {};
  if (json !== undefined) {
    opts.method = opts.method || "POST";
    opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    opts.body = JSON.stringify(json);
  }
  const reading = !opts.method || opts.method === "GET";
  // A hand-made timer: AbortSignal.timeout is missing on iPhones before iOS 16.
  const stop = reading && !opts.signal ? new AbortController() : null;
  const timer = stop ? setTimeout(() => stop.abort(), READ_MS) : undefined;
  try {
    const r = await fetch(url, stop ? { ...opts, signal: stop.signal } : opts);
    if (r.status === 401) {
      window.location.href = loginPath(window.location.pathname, window.location.search);
      throw new ApiError("denied", "Not signed in", 401);
    }
    const data = await r.json().catch((e) => {
      if (stop?.signal.aborted) throw e;
      // A page that got something other than its data must not show it as an empty list.
      if (reading && r.ok) throw fromStatus(500);
      return {};
    });
    if (!r.ok) throw fromStatus(r.status, data.error);
    return data as T;
  } catch (e) {
    throw fromFailure(e);
  } finally {
    clearTimeout(timer);
  }
}
