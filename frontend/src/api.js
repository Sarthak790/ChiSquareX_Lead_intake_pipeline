// Thin client for the FastAPI backend. Every error surfaces the server's {"error": "..."} message.

async function req(path, { method = "GET", json, body } = {}) {
  const res = await fetch(path, {
    method,
    headers: json !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: json !== undefined ? JSON.stringify(json) : body,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text || res.statusText };
  }
  if (!res.ok) {
    const err = new Error(data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

const qs = (params) =>
  new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString();

export const api = {
  ingest: (source, raw_text) => req("/api/ingest?channel=ui", { method: "POST", json: { source, raw_text } }),
  leads: (status, q) => req(`/api/leads?${qs({ status, q, limit: 200 })}`),
  lead: (id) => req(`/api/leads/${id}`),
  edit: (id, changes) => req(`/api/leads/${id}`, { method: "PATCH", json: changes }),
  approve: (id) => req(`/api/leads/${id}/approve`, { method: "POST" }),
  reject: (id) => req(`/api/leads/${id}/reject`, { method: "POST" }),
  retryWebhook: (id) => req(`/api/leads/${id}/retry-webhook`, { method: "POST" }),
  uploadCsv: (file) => {
    const fd = new FormData();
    fd.append("file", file);
    return req("/api/batches", { method: "POST", body: fd });
  },
  batch: (id) => req(`/api/batches/${id}`),
  settings: () => req("/api/settings"),
  saveSettings: (url) => req("/api/settings", { method: "PUT", json: { outbound_webhook_url: url } }),
  testWebhook: () => req("/api/settings/test", { method: "POST" }),
  deliveries: (failedOnly) => req(`/api/settings/deliveries?${qs({ failed_only: failedOnly ? "true" : undefined, limit: 30 })}`),
  exportUrl: (status, q) => `/api/leads/export.csv?${qs({ status, q })}`,
};

export const fmtTime = (iso) => {
  if (!iso) return "";
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + "Z"); // naive timestamps are UTC
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
};
