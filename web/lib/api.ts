"use client";
import { loginPath } from "@/lib/nextPath";

export async function api<T = any>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const opts: RequestInit = { ...init };
  if (init?.json !== undefined) {
    opts.method = opts.method || "POST";
    opts.headers = { "Content-Type": "application/json", ...(init.headers || {}) };
    opts.body = JSON.stringify(init.json);
  }
  const r = await fetch(url, opts);
  if (r.status === 401) {
    window.location.href = loginPath(window.location.pathname, window.location.search);
    throw new Error("Not signed in");
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data as T;
}
