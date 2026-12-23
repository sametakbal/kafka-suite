import { useState, type ReactNode } from "react";
import { useApp } from "../../state";
import { secretKey, secrets, store } from "../../lib/rpc";
import type { Settings, Theme } from "../../lib/types";
import { Icon, Spinner, Switch } from "../ui";
import { KEYCHAIN } from "./ConnectionDrawer";
import { isSecured } from "../../lib/protocol";

function Row({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "200px minmax(0,1fr)", gap: 20, alignItems: "center", padding: "16px 0", borderBottom: "1px solid var(--line-soft)" }}>
      <div><div style={{ fontSize: 13, fontWeight: 500 }}>{title}</div><div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 2 }}>{sub}</div></div>
      <div>{children}</div>
    </div>
  );
}

function NumberSetting({ field, min, max, note }: { field: "messageLimit" | "liveBuffer"; min: number; max: number; note: string }) {
  const settings = useApp((s) => s.settings);
  const saveSettings = useApp((s) => s.saveSettings);
  const [text, setText] = useState(String(settings[field]));
  const commit = () => {
    const v = Math.max(min, Math.min(max, Number(text) || (field === "messageLimit" ? 50 : 100)));
    setText(String(v));
    void saveSettings({ [field]: v } as Partial<Settings>);
  };
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
      <input className="input mono" style={{ width: 110 }} value={text} onChange={(e) => setText(e.target.value.replace(/\D/g, ""))} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
      <span style={{ fontSize: 12, color: "var(--faint)" }}>{note}</span>
    </div>
  );
}

export default function SettingsDialog() {
  const settings = useApp((s) => s.settings);
  const connections = useApp((s) => s.connections);
  const checkingUpdate = useApp((s) => s.checkingUpdate);
  const availableUpdate = useApp((s) => s.availableUpdate);
  const { saveSettings, setOverlay, showToast, checkForUpdates } = useApp.getState();
  const [confirm, setConfirm] = useState(false);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);
  const saved = connections.filter((c) => c.savePassword && isSecured(c.securityProtocol));

  const runUpdateCheck = async () => {
    setUpdateMsg(null);
    const result = await checkForUpdates(false);
    if (result === "up-to-date") setUpdateMsg(`You're up to date (v${__APP_VERSION__})`);
    else if (result === "error") setUpdateMsg("Could not reach GitHub Releases");
  };

  const forgetAll = async () => {
    for (const c of saved) {
      await Promise.all([secrets.delete(secretKey.password(c.id)), secrets.delete(secretKey.truststore(c.id)), secrets.delete(secretKey.keystore(c.id))]).catch(() => undefined);
    }
    // Live connections keep working; the next connect will need the password again.
    const updated = connections.map((c) => (c.savePassword ? { ...c, savePassword: false } : c));
    useApp.setState({ connections: updated });
    await store.write("connections", { version: 1, connections: updated });
    setConfirm(false);
    showToast({ tone: "ok", title: "Saved passwords removed", sub: `${saved.length} connection${saved.length === 1 ? "" : "s"} will ask again` });
  };

  const themes: [Theme, string, string, string][] = [
    ["dark", "Dark", "ph-moon", "#16191d"], ["light", "Light", "ph-sun", "#f7f8f9"], ["system", "System", "ph-monitor", "linear-gradient(90deg,#16191d 50%,#f7f8f9 50%)"],
  ];

  return (
    <div className="modal" style={{ top: 110, width: 720 }}>
      <div style={{ height: 56, flex: "none", display: "flex", alignItems: "center", gap: 10, padding: "0 12px 0 22px", borderBottom: "1px solid var(--line)" }}>
        <Icon name="ph-gear-six" size={19} color="var(--muted)" />
        <span style={{ fontSize: 15, fontWeight: 600, flex: 1 }}>Settings</span>
        <button className="icon-btn" onClick={() => setOverlay(null)}><Icon name="ph-x" /></button>
      </div>
      <div style={{ padding: "6px 22px 20px", overflow: "auto" }}>
        <Row title="Theme" sub="Applies to all windows">
          <div style={{ display: "flex", gap: 8 }}>
            {themes.map(([k, label, icon, prev]) => (
              <div key={k} onClick={() => void saveSettings({ theme: k })} style={{ flex: 1, display: "flex", flexDirection: "column", gap: 7, padding: 8, borderRadius: 7, border: `1px solid ${settings.theme === k ? "var(--accent)" : "var(--line2)"}`, cursor: "pointer", background: settings.theme === k ? "var(--accent-bg)" : "transparent" }}>
                <div style={{ height: 44, borderRadius: 4, background: prev, border: "1px solid var(--line)" }} />
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}><Icon name={icon} />{label}</div>
              </div>
            ))}
          </div>
        </Row>
        <Row title="Messages to read" sub="Latest messages loaded per topic">
          <NumberSetting field="messageLimit" min={10} max={5000} note="10 – 5,000, merged across all partitions." />
        </Row>
        <Row title="Live buffer" sub="Messages kept while live tailing">
          <NumberSetting field="liveBuffer" min={20} max={5000} note="Older messages drop off as new ones arrive." />
        </Row>
        <Row title="Control characters" sub="CR, LF, TAB, SOH, STX, ETX… in values">
          <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12.5, cursor: "pointer" }} onClick={() => void saveSettings({ showControlChars: !settings.showControlChars })}>
            <Switch on={settings.showControlChars} onChange={(v) => void saveSettings({ showControlChars: v })} />
            Show as markers
            <span className="mono" style={{ fontSize: 11, color: "var(--faint)" }}>e.g. A<span style={{ color: "var(--warn)" }}>[SOH]</span>B<span>[CR][LF]</span> · ␍␊ in the list</span>
          </div>
        </Row>
        <Row title="Updates" sub={`Current version v${__APP_VERSION__}`}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12.5, cursor: "pointer" }} onClick={() => void saveSettings({ checkUpdates: !settings.checkUpdates })}>
              <Switch on={settings.checkUpdates} onChange={(v) => void saveSettings({ checkUpdates: v })} />
              Check for new releases on startup
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <button className="btn sm" onClick={() => void runUpdateCheck()} disabled={checkingUpdate}>
                {checkingUpdate ? <Spinner size={12} /> : <Icon name="ph-arrows-clockwise" />}
                Check now
              </button>
              {availableUpdate && (
                <button className="btn link sm" onClick={() => setOverlay({ kind: "update" })}>
                  View v{availableUpdate.version}
                </button>
              )}
              {updateMsg && <span style={{ fontSize: 12, color: "var(--muted)" }}>{updateMsg}</span>}
            </div>
          </div>
        </Row>
        <div style={{ marginTop: 16, padding: 14, display: "flex", gap: 12, borderRadius: 7, background: "var(--bg)", border: "1px solid var(--line)" }}>
          <Icon name="ph-shield-check" size={22} color="var(--ok)" />
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 500 }}>Saved passwords live in your OS secure storage</div>
            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4, lineHeight: 1.5, textWrap: "pretty" }}>
              {KEYCHAIN}, under service <span className="mono" style={{ color: "var(--text)" }}>kafka-suite</span>. Connection files and JSON exports never contain SASL passwords or store passwords.
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center" }}>
              {confirm ? (
                <>
                  <button className="btn danger sm" onClick={() => void forgetAll()}>Yes, forget {saved.length}</button>
                  <button className="btn ghost sm" onClick={() => setConfirm(false)}>Cancel</button>
                </>
              ) : (
                <button className="btn danger sm" onClick={() => setConfirm(true)} disabled={!saved.length}>Forget all saved passwords</button>
              )}
              <span style={{ fontSize: 11.5, color: "var(--faint)" }}>{saved.length} connection{saved.length === 1 ? "" : "s"} with saved secrets</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
