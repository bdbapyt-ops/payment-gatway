import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import {
  Link,
  NavLink,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import {
  API_BASE_URL,
  api,
  asObject,
  asRows,
  displayValue,
  type JsonObject,
} from "./api";
import { useAuth } from "./auth";
import { createDevicePairingConfigJson } from "./device-pairing";
import { poishaToBdt } from "./utils";

const navigation = [
  { label: "Overview", path: "/", icon: "◫" },
  { label: "API Management", path: "/api-management", icon: "⌘" },
  { label: "Mobile Devices", path: "/mobile-devices", icon: "▯" },
  { label: "Payment Methods", path: "/payment-methods", icon: "◈" },
  { label: "Receiver Accounts", path: "/receiver-accounts", icon: "⇄" },
  { label: "Transactions", path: "/transactions", icon: "≡" },
  { label: "Webhook Settings", path: "/webhook", icon: "↗" },
  { label: "API Docs", path: "/docs", icon: "▤" },
  { label: "Account Settings", path: "/account", icon: "⚙" },
];

type Resource = { data: unknown; loading: boolean; error: string; reload: () => void };
function useResource(loader: () => Promise<unknown>, dependencies: unknown[] = []): Resource {
  const [data, setData] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    loader()
      .then((response) => {
        if (active) setData(response);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "The request failed.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  // The caller supplies stable API loader functions and dependency keys.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...dependencies, revision]);

  return { data, loading, error, reload };
}

function PageTitle({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="page-title">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions}
    </div>
  );
}

function ResourceState({ resource, onRetry }: { resource: Resource; onRetry?: () => void }) {
  if (resource.loading) return <div className="state-inline" role="status">Loading…</div>;
  if (resource.error) {
    return (
      <div className="alert" role="alert">
        {resource.error} <button className="text-button" onClick={onRetry ?? resource.reload}>Try again</button>
      </div>
    );
  }
  return null;
}

function EmptyState({ children = "No records have been returned yet." }: { children?: ReactNode }) {
  return <div className="empty-state">{children}</div>;
}

function DataTable({ rows, emptyMessage }: { rows: JsonObject[]; emptyMessage?: string }) {
  const columns = useMemo(() => {
    const allKeys = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
    return allKeys.filter((key) => !/secret|token|password/i.test(key));
  }, [rows]);

  if (!rows.length) return <EmptyState>{emptyMessage}</EmptyState>;
  if (!columns.length) return <EmptyState>No displayable fields were returned.</EmptyState>;
  return (
    <div className="table-scroll">
      <table>
        <thead><tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={String(row.id ?? row.keyId ?? index)}>
              {columns.map((column) => <td key={column}>{displayValue(row[column])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function smsDisplayRows(value: unknown): JsonObject[] {
  return asRows(value).map((row) => {
    const { amountPoisha, smsReceivedAt, receivedAt, ...fields } = row;
    return {
      ...fields,
      amount: `BDT ${poishaToBdt(amountPoisha)}`,
      receivedAt: smsReceivedAt ?? receivedAt,
    };
  });
}

function JsonPanel({ data }: { data: unknown }) {
  return <pre className="json-panel">{JSON.stringify(data, null, 2)}</pre>;
}

function OverviewPage() {
  const resource = useResource(api.overview);
  const object = asObject(resource.data);
  const rows = asRows(object.recentTransactions ?? object.transactions, "transactions", "items");
  const smsRows = smsDisplayRows(object.recentSmsTransactions);
  const metrics = [
    { label: "Total transactions", value: formatCount(object.totalTransactions) },
    { label: "Successful payments", value: formatCount(object.successfulPayments) },
    { label: "Pending payments", value: formatCount(object.pendingPayments) },
    { label: "Failed payments", value: formatCount(object.failedPayments) },
    { label: "Total matched amount", value: `BDT ${poishaToBdt(object.totalMatchedAmountPoisha)}` },
    { label: "SMS transactions (last 3 days)", value: formatCount(object.smsTransactionsLast3DaysCount) },
    { label: "SMS amount (last 3 days)", value: `BDT ${poishaToBdt(object.smsTransactionsLast3DaysAmountPoisha)}` },
  ];
  return (
    <>
      <PageTitle title="Overview" description="A live snapshot of your merchant account." />
      <ResourceState resource={resource} />
      {!resource.loading && !resource.error && (
        <section className="panel">
          <h2>Account overview</h2>
          {Object.keys(object).length ? (
            <div className="overview-metrics">
              {metrics.map((metric) => (
                <article className="metric-card" key={metric.label}>
                  <span>{metric.label}</span>
                  <strong>{metric.value}</strong>
                </article>
              ))}
            </div>
          ) : <EmptyState>No overview data was returned.</EmptyState>}
        </section>
      )}
      {!resource.loading && !resource.error && (
        <section className="panel">
          <h2>Recent transactions</h2>
          <DataTable rows={rows} emptyMessage="No recent transactions were returned." />
        </section>
      )}
      {!resource.loading && !resource.error && (
        <section className="panel">
          <h2>Recent SMS transactions · last 3 days</h2>
          <DataTable rows={smsRows} emptyMessage="No eligible SMS transactions were received in the last 3 days." />
        </section>
      )}
    </>
  );
}

function formatCount(value: unknown): string {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value.toLocaleString()
    : "—";
}

function ApiManagementPage() {
  const resource = useResource(api.keys);
  const requests = useResource(api.apiRequests);
  const rows = asRows(resource.data, "apiKeys", "keys", "items");
  const requestRows = asRows(requests.data, "requests", "items");
  const [keyName, setKeyName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [created, setCreated] = useState<unknown>(null);
  const [actionKeyId, setActionKeyId] = useState("");

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(""); setMessage(""); setCreated(null);
    try {
      const result = await api.createKey({ name: keyName.trim() });
      setCreated(result);
      setMessage("API key created. Copy any one-time credential now; it may not be shown again.");
      setKeyName("");
      resource.reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not create API key.");
    } finally { setBusy(false); }
  }

  async function revoke(row: JsonObject) {
    const id = row.id ?? row.keyId;
    if (typeof id !== "string" && typeof id !== "number") return;
    setActionKeyId(String(id));
    setError(""); setMessage("");
    try {
      await api.revokeKey(String(id));
      setMessage("API key revoked.");
      resource.reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not revoke key."); }
    finally { setActionKeyId(""); }
  }

  async function regenerate(row: JsonObject) {
    const id = row.id ?? row.keyId;
    if (typeof id !== "string" && typeof id !== "number") return;
    setActionKeyId(String(id)); setError(""); setMessage(""); setCreated(null);
    try {
      const result = await api.regenerateKey(String(id));
      setCreated(result);
      setMessage("Secret regenerated. Copy it now; the previous secret is invalid and this secret is shown once.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not regenerate secret.");
    } finally { setActionKeyId(""); }
  }

  return (
    <>
      <PageTitle title="API Management" description="Create and revoke keys issued by the backend." />
      <section className="panel">
        <h2>Create an API key</h2>
        <form className="inline-form" onSubmit={create}>
          <label>Key name<input required value={keyName} onChange={(event) => setKeyName(event.target.value)} /></label>
          <button className="button primary" disabled={busy}>{busy ? "Creating…" : "Create key"}</button>
        </form>
        <p className="muted">Generated credentials are returned by the backend and are not embedded in this application.</p>
        {created !== null && <JsonPanel data={created} />}
        {message && <p className="success-text" role="status">{message}</p>}
        {error && <p className="alert" role="alert">{error}</p>}
      </section>
      <section className="panel">
        <div className="section-heading"><h2>Existing API keys</h2><button className="button secondary" onClick={resource.reload}>Refresh</button></div>
        <ResourceState resource={resource} />
        {!resource.loading && !resource.error && !rows.length && <EmptyState>No API keys were returned.</EmptyState>}
        {!resource.loading && !resource.error && rows.map((row, index) => (
          <div className="record-row" key={String(row.id ?? row.keyId ?? index)}>
            <div className="record-content">
              <strong>{displayValue(row.label ?? row.id ?? "API key")}</strong>
              <span>Status: {displayValue(row.status)} · Created: {displayValue(row.createdAt)} · Last used: {displayValue(row.lastUsedAt)}</span>
            </div>
            <div className="button-group">
              <button className="button secondary" disabled={Boolean(actionKeyId)} onClick={() => void regenerate(row)}>{actionKeyId === String(row.id) ? "Regenerating…" : "Regenerate secret"}</button>
              <button className="button danger" disabled={Boolean(actionKeyId)} onClick={() => void revoke(row)}>Revoke</button>
            </div>
          </div>
        ))}
      </section>
      <section className="panel">
        <div className="section-heading"><h2>Recent API requests</h2><button className="button secondary" onClick={requests.reload}>Refresh</button></div>
        <ResourceState resource={requests} />
        {!requests.loading && !requests.error && <DataTable rows={requestRows} emptyMessage="No API requests were returned." />}
      </section>
    </>
  );
}

function MobileDevicesPage() {
  const devices = useResource(api.devices);
  const codes = useResource(api.pairingCodes);
  const smsTemplates = useResource(api.smsTemplates);
  const deviceRows = asRows(devices.data, "devices", "items");
  const codeRows = asRows(codes.data, "pairingCodes", "codes", "items");
  const templateRows = asRows(smsTemplates.data, "templates", "items");
  const [busy, setBusy] = useState(false);
  const [deviceActionId, setDeviceActionId] = useState("");
  const [templateActionId, setTemplateActionId] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [createdConfig, setCreatedConfig] = useState("");
  const [createdExpiresAt, setCreatedExpiresAt] = useState("");

  async function createCode() {
    setBusy(true); setError(""); setMessage(""); setCreatedConfig("");
    try {
      const value = await api.createPairingCode();
      const response = asObject(value);
      const pairingCode = typeof response.pairingCode === "string"
        ? response.pairingCode
        : "";
      setCreatedConfig(createDevicePairingConfigJson(API_BASE_URL, pairingCode));
      setCreatedExpiresAt(
        typeof response.expiresAt === "string" ? response.expiresAt : "",
      );
      codes.reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not create a pairing code."); }
    finally { setBusy(false); }
  }

  async function copyPairingConfig() {
    try {
      await navigator.clipboard.writeText(createdConfig);
      setMessage("Pairing JSON copied. It contains a one-time code; share it only with the intended device.");
    } catch {
      setMessage("Copy was unavailable. Select and copy the pairing JSON manually.");
    }
  }

  async function revoke(row: JsonObject) {
    const id = row.id ?? row.deviceId;
    if (id === undefined || id === null) return;
    setDeviceActionId(String(id)); setError(""); setMessage("");
    try {
      await api.revokeDevice(String(id));
      setMessage("Device revoked.");
      devices.reload();
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not revoke device."); }
    finally { setDeviceActionId(""); }
  }

  async function deleteRevokedDevice(row: JsonObject) {
    const id = row.id ?? row.deviceId;
    if (id === undefined || id === null) return;
    if (!window.confirm("Permanently delete this revoked device record? This cannot be undone.")) return;
    setDeviceActionId(String(id)); setError(""); setMessage("");
    try {
      await api.deleteRevokedDevice(String(id));
      setMessage("Revoked device record deleted.");
      devices.reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not delete the revoked device.");
    } finally { setDeviceActionId(""); }
  }

  async function setSmsTemplateActive(row: JsonObject) {
    const id = typeof row.id === "string" ? row.id : "";
    if (!id || typeof row.active !== "boolean") return;
    const active = !row.active;
    setTemplateActionId(id); setError(""); setMessage("");
    try {
      await api.updateSmsTemplate(id, active);
      setMessage(active ? "Backend template validation enabled." : "Backend template validation disabled.");
      smsTemplates.reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update the backend SMS template.");
    } finally { setTemplateActionId(""); }
  }

  function connectionStatus(value: unknown): string {
    if (typeof value !== "string") return "Unknown";
    const heartbeat = Date.parse(value);
    if (!Number.isFinite(heartbeat)) return "Unknown";
    return Date.now() - heartbeat <= 30 * 60 * 1000 ? "Connected" : "Disconnected";
  }

  return (
    <>
      <PageTitle title="Mobile Devices" description="Pair and manage devices registered to this merchant." actions={<button className="button primary" disabled={busy} onClick={() => void createCode()}>{busy ? "Generating…" : "Generate pairing code"}</button>} />
      {error && <p className="alert" role="alert">{error}</p>}
      {message && <p className="muted" role="status">{message}</p>}
      {createdConfig && (
        <section className="panel">
          <h2>Device pairing JSON</h2>
          <pre className="json-panel">{createdConfig}</pre>
          <div className="button-group">
            <button className="button secondary" onClick={() => void copyPairingConfig()}>
              Copy pairing JSON
            </button>
          </div>
          {createdExpiresAt && <p className="muted">One-time code expires at {createdExpiresAt}.</p>}
          <p className="muted">Share only with the intended device operator. The code can be used once.</p>
        </section>
      )}
      <section className="panel">
        <h2>Backend SMS template approvals</h2>
        <p className="muted">
          Enable only the reviewed templates you use. The backend also requires an active receiver
          account for each provider before accepting its SMS events.
        </p>
        <ResourceState resource={smsTemplates} />
        {!smsTemplates.loading && !smsTemplates.error && templateRows.map((row) => {
          const id = typeof row.id === "string" ? row.id : "";
          return (
            <div className="record-row" key={id}>
              <div className="record-content">
                <strong>{displayValue(row.provider)} · {displayValue(row.senderId)}</strong>
                <span>Parser: {displayValue(row.parserVersion)}</span>
                <span>Backend approval: {row.active === true ? "Enabled" : "Disabled"}</span>
              </div>
              <button
                className={row.active === true ? "button danger" : "button secondary"}
                disabled={!id || Boolean(templateActionId)}
                onClick={() => void setSmsTemplateActive(row)}
              >
                {templateActionId === id
                  ? "Saving…"
                  : row.active === true ? "Disable" : "Enable"}
              </button>
            </div>
          );
        })}
      </section>
      <section className="panel">
        <h2>Pairing codes</h2><ResourceState resource={codes} />
        {!codes.loading && !codes.error && <DataTable rows={codeRows} emptyMessage="No pairing codes were returned." />}
      </section>
      <section className="panel">
        <h2>Registered devices</h2><ResourceState resource={devices} />
        {!devices.loading && !devices.error && !deviceRows.length && <EmptyState>No registered devices were returned.</EmptyState>}
        {!devices.loading && !devices.error && deviceRows.map((row, index) => (
          <div className="record-row" key={String(row.id ?? row.deviceId ?? index)}>
            <div className="record-content">
              <strong>{displayValue(row.deviceName ?? row.name ?? "Device")}</strong>
              <span>Device ID: {displayValue(row.id ?? row.deviceId)}</span>
              <span>Connection: {connectionStatus(row.lastHeartbeatAt)}</span>
              <span>Last heartbeat: {displayValue(row.lastHeartbeatAt ?? row.lastSeenAt)}</span>
              <span>Last SMS event received: {displayValue(row.lastSmsEventReceivedAt)}</span>
              <span>Last successful API sync: {displayValue(row.lastSuccessfulApiSyncAt)}</span>
              <span>Registration status: {displayValue(row.status)}</span>
            </div>
            {row.status === "ACTIVE" && (
              <button
                className="button danger"
                disabled={Boolean(deviceActionId)}
                onClick={() => void revoke(row)}
              >
                {deviceActionId === String(row.id ?? row.deviceId) ? "Revoking…" : "Revoke"}
              </button>
            )}
            {row.status === "REVOKED" && (
              <button
                className="button danger"
                disabled={Boolean(deviceActionId)}
                onClick={() => void deleteRevokedDevice(row)}
              >
                {deviceActionId === String(row.id ?? row.deviceId) ? "Deleting…" : "Delete"}
              </button>
            )}
          </div>
        ))}
      </section>
    </>
  );
}

function PaymentMethodsPage() {
  const resource = useResource(api.overview);
  const object = asObject(resource.data);
  const methods = asRows(object.activePaymentMethods, "activePaymentMethods", "paymentMethods", "methods");
  return (
    <>
      <PageTitle title="Payment Methods" description="Active methods are read from the server overview; this dashboard does not invent provider configuration." />
      <section className="panel">
        <div className="section-heading"><h2>Active payment methods</h2><button className="button secondary" onClick={resource.reload}>Refresh</button></div>
        <ResourceState resource={resource} />
        {!resource.loading && !resource.error && <DataTable rows={methods} emptyMessage="The server returned no active payment methods." />}
      </section>
    </>
  );
}

function ReceiverAccountsPage() {
  const resource = useResource(api.receiverAccounts);
  const rows = asRows(resource.data, "receiverAccounts", "accounts", "items");
  const emptyForm = { provider: "BKASH" as "BKASH" | "NAGAD", number: "", label: "", active: true, isDefault: false };
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function edit(row: JsonObject) {
    const id = row.id ?? row.accountId;
    if (id === undefined || id === null) return;
    setBusy(true); setError("");
    try {
      const current = asObject(asObject(await api.receiverAccount(String(id))).receiverAccount);
      setEditing(String(id));
      setForm({
        provider: current.provider === "NAGAD" ? "NAGAD" : "BKASH",
        number: typeof current.number === "string" ? current.number : "",
        label: typeof current.label === "string" ? current.label : "",
        active: current.active === true,
        isDefault: current.isDefault === true,
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load receiver account.");
    } finally { setBusy(false); }
  }

  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setMessage("");
    const body = {
      provider: form.provider,
      number: form.number.trim(),
      label: form.label.trim(),
      active: form.active,
      isDefault: form.isDefault,
    };
    try {
      if (editing) await api.updateReceiverAccount(editing, body);
      else await api.createReceiverAccount(body);
      setMessage(editing ? "Receiver account updated." : "Receiver account created.");
      setEditing(null); setForm(emptyForm); resource.reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save receiver account."); }
    finally { setBusy(false); }
  }

  async function remove(row: JsonObject) {
    const id = row.id ?? row.accountId;
    if (id === undefined || id === null) return;
    setError(""); setMessage("");
    try { await api.deleteReceiverAccount(String(id)); setMessage("Receiver account deleted."); resource.reload(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not delete receiver account."); }
  }

  return (
    <>
      <PageTitle title="Receiver Accounts" description="Manage receiver accounts using the dashboard API." />
      <section className="panel">
        <h2>{editing ? "Edit receiver account" : "Add receiver account"}</h2>
        <form className="form-grid" onSubmit={save}>
          <label>Provider<select required value={form.provider} onChange={(event) => setForm({ ...form, provider: event.target.value as "BKASH" | "NAGAD" })}><option value="BKASH">bKash</option><option value="NAGAD">Nagad</option></select></label>
          <label>Receiver number<input required inputMode="tel" value={form.number} onChange={(event) => setForm({ ...form, number: event.target.value })} /></label>
          <label>Label<input required value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })} /></label>
          <label className="checkbox-label"><input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked, isDefault: event.target.checked ? form.isDefault : false })} /> Active</label>
          <label className="checkbox-label"><input type="checkbox" checked={form.isDefault} disabled={!form.active} onChange={(event) => setForm({ ...form, isDefault: event.target.checked })} /> Default for this provider</label>
          <div className="form-actions"><button className="button primary" disabled={busy}>{busy ? "Saving…" : editing ? "Save changes" : "Add account"}</button>{editing && <button type="button" className="button secondary" onClick={() => { setEditing(null); setForm(emptyForm); }}>Cancel</button>}</div>
        </form>
        <p className="muted">Only provider, number, label, active, and isDefault are sent to the server.</p>
        {message && <p role="status" className="success-text">{message}</p>}
        {error && <p role="alert" className="alert">{error}</p>}
      </section>
      <section className="panel">
        <div className="section-heading"><h2>Configured receiver accounts</h2><button className="button secondary" onClick={resource.reload}>Refresh</button></div>
        <ResourceState resource={resource} />
        {!resource.loading && !resource.error && !rows.length && <EmptyState>No receiver accounts were returned.</EmptyState>}
        {!resource.loading && !resource.error && rows.map((row, index) => (
          <div className="record-row" key={String(row.id ?? row.accountId ?? index)}>
            <div className="record-content"><strong>{displayValue(row.label ?? row.number ?? row.id ?? "Receiver account")}</strong><span>{displayValue(row.provider)} · {displayValue(row.number)} · {row.active === true ? "Active" : "Inactive"}{row.isDefault === true ? " · Default" : ""}</span></div>
            <div className="button-group"><button className="button secondary" disabled={busy} onClick={() => void edit(row)}>Edit</button><button className="button danger" onClick={() => void remove(row)}>Delete</button></div>
          </div>
        ))}
      </section>
    </>
  );
}

function TransactionsPage() {
  const resource = useResource(api.transactions);
  const object = asObject(resource.data);
  const smsRows = smsDisplayRows(object.smsTransactionsLast3Days);
  const rows = asRows(object.transactions, "items").filter((row) => row.kind !== "SMS_CANDIDATE");
  return (
    <>
      <PageTitle title="Transactions" description="Payment requests and eligible SMS transactions received in the last 3 days." actions={<button className="button secondary" onClick={resource.reload}>Refresh</button>} />
      <section className="panel">
        <ResourceState resource={resource} />
        {!resource.loading && !resource.error && (
          <>
            <h2>SMS transactions · last 3 days</h2>
            <div className="overview-metrics">
              <article className="metric-card">
                <span>SMS transactions</span>
                <strong>{formatCount(object.smsTransactionsLast3DaysCount)}</strong>
              </article>
              <article className="metric-card">
                <span>SMS amount</span>
                <strong>BDT {poishaToBdt(object.smsTransactionsLast3DaysAmountPoisha)}</strong>
              </article>
            </div>
            <DataTable rows={smsRows} emptyMessage="No eligible SMS transactions were received in the last 3 days." />
          </>
        )}
      </section>
      <section className="panel">
        <h2>Payment requests</h2>
        {!resource.loading && !resource.error && <DataTable rows={rows} emptyMessage="No payment requests were returned." />}
      </section>
    </>
  );
}

function WebhookPage() {
  const resource = useResource(api.webhook);
  const deliveries = useResource(api.webhookDeliveries);
  const deliveryRows = asRows(deliveries.data, "deliveries", "items");
  const [url, setUrl] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [rotateSecret, setRotateSecret] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [signingSecret, setSigningSecret] = useState("");
  const [hasSigningSecret, setHasSigningSecret] = useState(false);

  useEffect(() => {
    if (!resource.loading && !resource.error && resource.data !== null) {
      const settings = asObject(resource.data);
      setUrl(typeof settings.url === "string" ? settings.url : "");
      setEnabled(settings.enabled === true);
      setHasSigningSecret(settings.hasSigningSecret === true);
      setRotateSecret(false);
    }
  }, [resource.data, resource.error, resource.loading]);

  async function save(event: FormEvent) {
    event.preventDefault(); setError(""); setMessage("");
    const body = { url: url.trim(), enabled, ...(rotateSecret ? { rotateSecret: true } : {}) };
    setSigningSecret("");
    setSaving(true);
    try {
      const result = asObject(await api.saveWebhook(body));
      setMessage("Webhook settings saved.");
      setHasSigningSecret(true);
      setSigningSecret(typeof result.signingSecret === "string" ? result.signingSecret : "");
      setRotateSecret(false);
      resource.reload();
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save webhook settings."); }
    finally { setSaving(false); }
  }

  async function copySigningSecret() {
    try {
      await navigator.clipboard.writeText(signingSecret);
      setMessage("Signing secret copied. Store it securely now; it will not be shown again.");
    } catch {
      setMessage("Copy was unavailable. Copy the signing secret and store it securely now.");
    }
  }

  return (
    <>
      <PageTitle title="Webhook Settings" description="Configure the webhook URL and delivery state." />
      <section className="panel">
        <ResourceState resource={resource} />
        {!resource.loading && !resource.error && (
          <>
            <form className="stack" onSubmit={save}>
              <label>Webhook URL (HTTPS)<input type="url" required value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com/webhooks/payments" /></label>
              <label className="checkbox-label"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /> Enable webhook delivery</label>
              <p className="muted">Signing secret: {hasSigningSecret ? "configured" : "not configured"}. The secret is never returned by GET.</p>
              <label className="checkbox-label"><input type="checkbox" checked={rotateSecret} onChange={(event) => setRotateSecret(event.target.checked)} /> Rotate signing secret (one-time display)</label>
              <div><button className="button primary" disabled={saving}>{saving ? "Saving…" : "Save webhook settings"}</button><button type="button" className="button secondary margin-left" onClick={resource.reload}>Reload</button></div>
            </form>
            {message && <p role="status" className="success-text">{message}</p>}
            {error && <p role="alert" className="alert">{error}</p>}
            {signingSecret && (
              <div className="one-time-secret">
                <strong>Copy this signing secret now. It is shown only once.</strong>
                <code>{signingSecret}</code>
                <button className="button secondary" onClick={() => void copySigningSecret()}>Copy signing secret</button>
              </div>
            )}
          </>
        )}
      </section>
      <section className="panel">
        <div className="section-heading"><h2>Webhook delivery history</h2><button className="button secondary" onClick={deliveries.reload}>Refresh</button></div>
        <ResourceState resource={deliveries} />
        {!deliveries.loading && !deliveries.error && <DataTable rows={deliveryRows} emptyMessage="No webhook deliveries were returned." />}
      </section>
    </>
  );
}

const docsRoutes = [
  ["POST", "/api/v1/dashboard/bootstrap"],
  ["GET", "/api/v1/dashboard/overview"],
  ["GET", "/api/v1/dashboard/transactions"],
  ["GET, POST", "/api/v1/dashboard/api-keys"],
  ["POST", "/api/v1/dashboard/api-keys/:id/revoke"],
  ["POST", "/api/v1/dashboard/api-keys/:id/regenerate"],
  ["GET", "PUT /api/v1/dashboard/sms-templates"],
  ["GET, POST", "/api/v1/dashboard/devices/pairing-codes"],
  ["GET", "/api/v1/dashboard/devices"],
  ["POST", "/api/v1/dashboard/devices/:id/revoke"],
  ["DELETE", "/api/v1/dashboard/devices/:id (revoked devices only)"],
  ["GET, POST", "/api/v1/dashboard/receiver-accounts"],
  ["GET", "/api/v1/dashboard/receiver-accounts/:id"],
  ["PATCH, DELETE", "/api/v1/dashboard/receiver-accounts/:id"],
  ["GET, PUT", "/api/v1/dashboard/webhook"],
  ["GET, PATCH", "/api/v1/dashboard/account"],
];

function IntegrationExamples({ apiBase }: { apiBase: string }) {
  const examples = [
    {
      name: "Fetch (server-side JavaScript)",
      code: `const response = await fetch("${apiBase}/api/v1/payment/create", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-API-Key": process.env.MERCHANT_API_KEY,
    "X-API-Secret": process.env.MERCHANT_API_SECRET,
  },
  body: JSON.stringify({
    amount: 15000,
    currency: "BDT",
    order_id: "order-123",
    success_url: "https://shop.example/payment/success",
    cancel_url: "https://shop.example/payment/cancel",
  }),
});
if (!response.ok) throw new Error("Payment creation failed");
const { checkout_url } = await response.json();`,
    },
    {
      name: "Node.js",
      code: `import process from "node:process";

const response = await fetch("${apiBase}/api/v1/payment/create", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-API-Key": process.env.MERCHANT_API_KEY,
    "X-API-Secret": process.env.MERCHANT_API_SECRET,
  },
  body: JSON.stringify({
    amount: 15000,
    currency: "BDT",
    order_id: "order-123",
    success_url: "https://shop.example/payment/success",
    cancel_url: "https://shop.example/payment/cancel",
  }),
});
if (!response.ok) throw new Error(\`Payment API returned \${response.status}\`);
const payment = await response.json();
console.log("Hosted checkout URL:", payment.checkout_url);`,
    },
    {
      name: "PHP (cURL)",
      code: `<?php
$payload = [
    "amount" => 15000,
    "currency" => "BDT",
    "order_id" => "order-123",
    "success_url" => "https://shop.example/payment/success",
    "cancel_url" => "https://shop.example/payment/cancel",
];
$curl = curl_init("${apiBase}/api/v1/payment/create");
curl_setopt_array($curl, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => [
        "Content-Type: application/json",
        "X-API-Key: " . getenv("MERCHANT_API_KEY"),
        "X-API-Secret: " . getenv("MERCHANT_API_SECRET"),
    ],
    CURLOPT_POSTFIELDS => json_encode($payload),
]);
$body = curl_exec($curl);
$status = curl_getinfo($curl, CURLINFO_HTTP_CODE);
curl_close($curl);
if ($status < 200 || $status >= 300) {
    throw new RuntimeException("Payment creation failed");
}
$payment = json_decode($body, true);
header("Location: " . $payment["checkout_url"], true, 303);
exit;`,
    },
    {
      name: "Laravel",
      code: `use Illuminate\\Support\\Facades\\Http;

Route::post("/checkout", function () {
    $response = Http::withHeaders([
        "X-API-Key" => config("services.payment.api_key"),
        "X-API-Secret" => config("services.payment.api_secret"),
    ])->post("${apiBase}/api/v1/payment/create", [
        "amount" => 15000,
        "currency" => "BDT",
        "order_id" => "order-123",
        "success_url" => "https://shop.example/payment/success",
        "cancel_url" => "https://shop.example/payment/cancel",
    ])->throw();

    return redirect()->away($response->json("checkout_url"));
});`,
    },
    {
      name: "React",
      code: `type PayButtonProps = { checkoutUrl: string };

export function PayButton({ checkoutUrl }: PayButtonProps) {
  // checkoutUrl comes from your server after it creates the payment.
  // Never send X-API-Secret from this browser component.
  return <a href={checkoutUrl}>Continue to secure checkout</a>;
}`,
    },
  ];

  return (
    <div className="integration-examples">
      {examples.map((example) => (
        <details key={example.name}>
          <summary>{example.name}</summary>
          <pre className="json-panel">{example.code}</pre>
        </details>
      ))}
    </div>
  );
}

function ApiDocsPage() {
  const base = (import.meta.env.VITE_API_BASE_URL as string | undefined) || "https://your-api-host";
  return (
    <>
      <PageTitle title="API Docs" description="Backend API contract used by this dashboard." />
      <section className="panel">
        <h2>Authentication</h2>
        <p>Dashboard requests use the signed-in Firebase user's ID token in an Authorization bearer header. Server-side payment API requests use <code>X-API-Key</code> and <code>X-API-Secret</code>.</p>
        <pre className="json-panel">{"X-API-Key: <merchant-api-key>\nX-API-Secret: <merchant-api-secret>"}</pre>
        <div className="callout warning"><strong>Never put a merchant secret, provider credential, or privileged API key in browser JavaScript, a React bundle, or VITE_* configuration.</strong> Keep payment creation and device API operations on your server. Only return a hosted checkout URL to your customer. The API base URL is configured with <code>VITE_API_BASE_URL</code>.</div>
      </section>
      <section className="panel">
        <h2>Dashboard endpoints</h2>
        <div className="table-scroll"><table><thead><tr><th>Method</th><th>Path</th></tr></thead><tbody>{docsRoutes.map(([method, path]) => <tr key={path}><td>{method}</td><td><code>{path}</code></td></tr>)}</tbody></table></div>
        <p className="muted">Key list fields: label, id, status, createdAt, lastUsedAt. Create and regenerate return an apiKey and one-time secret. Never put the secret in a browser app.</p>
        <p className="muted">Pairing-code GET returns pairingCodes; create returns pairingCode and expiresAt. Mobile pairing/heartbeat APIs are backend/device-client only; this dashboard's device administration routes use Firebase-authenticated dashboard APIs.</p>
        <p className="muted">Webhook PUT accepts url, enabled, and optional rotateSecret; the response may contain a one-time signingSecret. Account PATCH accepts only businessName and optional supportEmail.</p>
        <p className="muted">Receiver accounts use provider (BKASH or NAGAD), number, label, active, and isDefault. Overview may return activePaymentMethods with provider and number.</p>
      </section>
      <section className="panel">
        <h2>Hosted checkout</h2>
        <p>Checkout GET returns paymentId, orderId, amountPoisha, currency, status, methods, merchantName and optional matched-payment fields. The customer selects a provider, copies its receiver number and submits only <code>{'{ provider, trxId }'}</code>. Status polling shows NOT_MATCHED for retry; on SMS_MATCHED, the customer explicitly chooses Continue using only the backend-returned successUrl.</p>
        <div className="table-scroll"><table><thead><tr><th>Method</th><th>Path</th></tr></thead><tbody>
          <tr><td>GET</td><td><code>/api/v1/checkout/:paymentId</code></td></tr>
          <tr><td>POST</td><td><code>/api/v1/checkout/:paymentId/submit</code></td></tr>
          <tr><td>GET</td><td><code>/api/v1/checkout/:paymentId/status</code></td></tr>
        </tbody></table></div>
        <h3>Server-side payment creation</h3>
        <p><code>POST /api/v1/payment/create</code> uses <code>X-API-Key</code> and <code>X-API-Secret</code>. Send integer <code>amount</code> in poisha, <code>currency: "BDT"</code>, <code>order_id</code>, and HTTPS <code>success_url</code> and <code>cancel_url</code> (optional HTTPS <code>webhook_url</code>). It returns <code>checkout_url</code>.</p>
      </section>
      <section className="panel">
        <h2>Integration examples</h2>
        <p>Each direct payment API request below must run on a trusted server and sends <code>X-API-Key</code> and <code>X-API-Secret</code>. The API creates a hosted payment session; use its returned <code>checkout_url</code>.</p>
        <IntegrationExamples apiBase={base} />
        <div className="callout warning"><strong>React browser code must never contain the merchant secret.</strong> Have your own server create the payment and return only the hosted checkout URL to React. The mobile device pairing/heartbeat API is for authorized backend/device clients, not browser integrations.</div>
      </section>
    </>
  );
}

function AccountPage() {
  const resource = useResource(api.account);
  const [businessName, setBusinessName] = useState("");
  const [supportEmail, setSupportEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!resource.loading && !resource.error && resource.data !== null) {
      const account = asObject(resource.data);
      setBusinessName(typeof account.businessName === "string" ? account.businessName : "");
      setSupportEmail(typeof account.supportEmail === "string" ? account.supportEmail : "");
    }
  }, [resource.data, resource.error, resource.loading]);

  async function save(event: FormEvent) {
    event.preventDefault(); setError(""); setMessage("");
    const body = {
      businessName: businessName.trim(),
      ...(supportEmail.trim() ? { supportEmail: supportEmail.trim() } : {}),
    };
    setSaving(true);
    try { await api.updateAccount(body); setMessage("Account settings saved."); resource.reload(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update account."); }
    finally { setSaving(false); }
  }

  return (
    <>
      <PageTitle title="Account Settings" description="Only business name and support email are editable." />
      <section className="panel">
        <ResourceState resource={resource} />
        {!resource.loading && !resource.error && (
          <form className="stack" onSubmit={save}>
            <label>Business name<input required value={businessName} onChange={(event) => setBusinessName(event.target.value)} /></label>
            <label>Support email (optional)<input type="email" value={supportEmail} onChange={(event) => setSupportEmail(event.target.value)} /></label>
            <div><button className="button primary" disabled={saving}>{saving ? "Saving…" : "Save account changes"}</button><button type="button" className="button secondary margin-left" onClick={resource.reload}>Reload</button></div>
            <p className="muted">Merchant ID and account status are read-only and are never included in the update request.</p>
            {message && <p role="status" className="success-text">{message}</p>}
            {error && <p role="alert" className="alert">{error}</p>}
          </form>
        )}
      </section>
    </>
  );
}

export default function Dashboard() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const current = navigation.find((item) => item.path === location.pathname) ?? navigation[0];
  const [menuOpen, setMenuOpen] = useState(false);

  async function signOut() {
    await logout();
    navigate("/login", { replace: true });
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${menuOpen ? "open" : ""}`}>
        <Link to="/" className="brand"><span className="brand-mark">P</span><span>Paydesk<small>MERCHANT PORTAL</small></span></Link>
        <nav aria-label="Main navigation">
          {navigation.map((item) => (
            <NavLink key={item.path} to={item.path} end={item.path === "/"} onClick={() => setMenuOpen(false)} className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
              <span className="nav-icon" aria-hidden="true">{item.icon}</span>{item.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="user-chip"><span className="avatar">{(user?.email?.[0] ?? "M").toUpperCase()}</span><span className="user-email">{user?.email ?? "Merchant"}</span></div>
          <button className="nav-link signout" onClick={() => void signOut()}><span className="nav-icon" aria-hidden="true">↪</span>Sign out</button>
        </div>
      </aside>
      {menuOpen && <button className="scrim" aria-label="Close navigation" onClick={() => setMenuOpen(false)} />}
      <main className="main-area">
        <header className="topbar">
          <button className="menu-toggle" aria-label="Open navigation menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>☰</button>
          <div className="breadcrumbs">Dashboard <span>/</span> <strong>{current.label}</strong></div>
          <span className="topbar-email">{user?.email}</span>
        </header>
        <div className="page-content">
          <Routes>
            <Route index element={<OverviewPage />} />
            <Route path="api-management" element={<ApiManagementPage />} />
            <Route path="mobile-devices" element={<MobileDevicesPage />} />
            <Route path="payment-methods" element={<PaymentMethodsPage />} />
            <Route path="receiver-accounts" element={<ReceiverAccountsPage />} />
            <Route path="transactions" element={<TransactionsPage />} />
            <Route path="webhook" element={<WebhookPage />} />
            <Route path="docs" element={<ApiDocsPage />} />
            <Route path="account" element={<AccountPage />} />
            <Route path="*" element={<OverviewPage />} />
          </Routes>
        </div>
      </main>
    </div>
  );
}
