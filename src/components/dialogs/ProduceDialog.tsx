import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { GEN_FUNCTIONS, hasPlaceholders, render } from "../../lib/generators";
import { connOf, useApp, type Overlay, type ProduceDraft } from "../../state";
import { produceAndReport } from "../../lib/drafts";
import { b64ToBytes, bytes, n } from "../../lib/format";
import { prettyXml, tokenizeJsonText, tokenizeXmlText, type Tok } from "../../lib/highlight";
import { pickValueFile } from "../../lib/transfer";
import type { ProduceHeader } from "../../lib/types";
import { EnvBadge, Field, Icon, Spinner, StatusDot } from "../ui";

type Validity = { label: string; ok: boolean | null };

function validity(body: string): Validity {
  const t = body.trim();
  if (!t) return { label: "Empty", ok: null };
  if (t.startsWith("{") || t.startsWith("[")) {
    try {
      JSON.parse(t);
      return { label: "Valid JSON", ok: true };
    } catch (e) {
      return { label: `JSON · ${(e as Error).message.replace(/^JSON\.parse: /, "").slice(0, 60)}`, ok: false };
    }
  }
  if (t.startsWith("<")) {
    const bad = new DOMParser().parseFromString(t, "application/xml").getElementsByTagName("parsererror").length > 0;
    return bad ? { label: "XML · not well-formed", ok: false } : { label: "Valid XML", ok: true };
  }
  return { label: "Plain text", ok: null };
}

export default function ProduceDialog({ overlay }: { overlay: Extract<Overlay, { kind: "produce" }> }) {
  const conn = useApp((s) => connOf(s, overlay.connId));
  const st = useApp((s) => s.status[overlay.connId]);
  const templates = useApp((s) => s.templates);
  const { setOverlay, showToast, saveTemplates } = useApp.getState();

  const opened = templates.find((t) => t.name === overlay.draftName);
  const [topic, setTopic] = useState(opened?.topic || overlay.topic);
  const [d, setD] = useState<ProduceDraft>(() => {
    const base: Partial<ProduceDraft> = opened
      ? { value: opened.value, key: opened.key, headers: opened.headers, partition: opened.partition, count: opened.count ?? 1 }
      : overlay.draft ?? {};
    return { value: "", key: "", headers: [], partition: null, count: 1, ...base };
  });
  const [cursor, setCursor] = useState({ ln: 1, col: 1 });
  const [sending, setSending] = useState(false);
  const [templateName, setTemplateName] = useState<string | null>(null);
  const [activeTemplate, setActiveTemplate] = useState(opened?.name ?? "");
  const taRef = useRef<HTMLTextAreaElement>(null);

  const setHeader = (i: number, p: Partial<ProduceHeader>) => setD((x) => ({ ...x, headers: x.headers.map((h, j) => (j === i ? { ...h, ...p } : h)) }));

  const binary = d.valueBase64 != null;
  const templated = !binary && [d.value, d.key, ...d.headers.map((h) => h.value)].some(hasPlaceholders);
  // Placeholders are checked as they will be sent, so {"n": {{randomInt(1, 9)}}} counts as valid JSON.
  const v = binary ? { label: "Binary", ok: null } : validity(render(d.value, { index: 1, now: Date.now() }));
  const size = binary ? b64ToBytes(d.valueBase64!).length : new TextEncoder().encode(d.value).length;
  const lines = useMemo<Tok[][]>(() => {
    const t = d.value.trimStart();
    if (t.startsWith("{") || t.startsWith("[")) return tokenizeJsonText(d.value);
    if (t.startsWith("<")) return tokenizeXmlText(d.value);
    return d.value.split("\n").map((l) => [{ t: l, c: "var(--text)" }]);
  }, [d.value]);
  const topics = (st?.topics ?? []).filter((t) => !t.internal);
  const partitions = topics.find((t) => t.name === topic.trim())?.partitions ?? 0;

  if (!conn) return null;

  const trackCursor = () => {
    const ta = taRef.current;
    if (!ta) return;
    const before = ta.value.slice(0, ta.selectionStart);
    const ln = before.split("\n").length;
    setCursor({ ln, col: ta.selectionStart - before.lastIndexOf("\n") });
  };

  const formatJson = () => {
    try {
      setD((x) => ({ ...x, value: JSON.stringify(JSON.parse(x.value), null, 2) }));
      setCursor({ ln: 1, col: 1 });
    } catch (e) {
      showToast({ tone: "err", title: "Not valid JSON", sub: (e as Error).message });
    }
  };
  const formatXml = () => {
    const p = prettyXml(d.value.trim());
    if (p) {
      setD((x) => ({ ...x, value: p }));
      setCursor({ ln: 1, col: 1 });
    } else showToast({ tone: "err", title: "Not well-formed XML" });
  };
  const loadFile = async () => {
    const f = await pickValueFile();
    if (!f) return;
    if (f.text != null) setD((x) => ({ ...x, value: f.text!, valueBase64: undefined, fileName: undefined }));
    else setD((x) => ({ ...x, value: "", valueBase64: f.base64, fileName: f.name }));
  };

  const insertAtCursor = (text: string) => {
    const ta = taRef.current;
    const s = ta?.selectionStart ?? d.value.length;
    const e = ta?.selectionEnd ?? s;
    setD((x) => ({ ...x, value: x.value.slice(0, s) + text + x.value.slice(e) }));
    requestAnimationFrame(() => {
      ta?.focus();
      ta?.setSelectionRange(s + text.length, s + text.length);
      trackCursor();
    });
  };

  const applyTemplate = (name: string) => {
    setActiveTemplate(name);
    const t = templates.find((x) => x.name === name);
    if (!t) return;
    setD((x) => ({ ...x, value: t.value, valueBase64: undefined, fileName: undefined, key: t.key, headers: t.headers, partition: t.partition, count: t.count ?? 1 }));
    if (t.topic) setTopic(t.topic);
  };
  const saveTemplate = async () => {
    const name = templateName?.trim();
    if (!name) return;
    const draft = { name, value: d.value, key: d.key, headers: d.headers, partition: d.partition, topic: topic.trim() || undefined, connId: conn.id, count: d.count };
    await saveTemplates([...templates.filter((t) => t.name !== name), draft]);
    setActiveTemplate(name);
    setTemplateName(null);
    showToast({ tone: "ok", title: `Draft "${name}" saved`, sub: draft.topic ? `Send it to ${draft.topic} from the Drafts list in one click` : undefined });
  };

  // Closes once the message is sent; the success toast reports it. On failure it stays open with the input intact.
  const send = async () => {
    if (!topic.trim() || sending) return;
    setSending(true);
    const ok = await produceAndReport(conn.id, {
      topic: topic.trim(), key: d.key === "" ? null : d.key, headers: d.headers, partition: d.partition, count: d.count,
      ...(binary ? { valueBase64: d.valueBase64 } : { value: d.value }),
    });
    if (ok) setOverlay(null);
    else setSending(false);
  };

  return (
    <div className="modal" style={{ top: 50, width: "min(1020px, calc(100% - 40px))", height: "min(800px, calc(100% - 80px))" }}>
      <div style={{ height: 58, flex: "none", display: "flex", alignItems: "center", gap: 12, padding: "0 12px 0 20px", borderBottom: "1px solid var(--line)" }}>
        <span style={{ fontSize: 15, fontWeight: 600 }}>Produce message</span>
        <div className="input mono" style={{ width: 280, height: 32, marginLeft: 8, fontSize: 12.5 }}>
          <Icon name="ph-rows" color="var(--muted)" />
          <input list="ks-produce-topics" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="topic.name" spellCheck={false} />
          <datalist id="ks-produce-topics">{topics.map((t) => <option key={t.name} value={t.name}>{t.partitions} partitions</option>)}</datalist>
        </div>
        <span style={{ fontSize: 12, color: "var(--muted)" }}>on</span>
        <span style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5 }}>
          <StatusDot state={st?.state} size={7} />{conn.name}<EnvBadge env={conn.env} />
        </span>
        <div className="spacer" />
        <button className="icon-btn" onClick={() => setOverlay(null)}><Icon name="ph-x" /></button>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "minmax(0,1fr) 320px" }}>
        <div style={{ minHeight: 0, display: "flex", flexDirection: "column", padding: "14px 16px 16px 20px", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span className="caps">VALUE</span>
            <span className="mono" style={{ height: 24, minWidth: 0, overflow: "hidden", display: "flex", alignItems: "center", gap: 6, padding: "0 8px", borderRadius: 4, fontSize: 11.5, fontWeight: 500, marginLeft: 6, background: v.ok === false ? "var(--err-bg)" : v.ok ? "var(--ok-bg)" : "var(--raised)", color: v.ok === false ? "var(--err)" : v.ok ? "var(--ok)" : "var(--muted)" }}>
              <Icon name={v.ok === false ? "ph-warning" : v.ok ? "ph-check" : "ph-text-aa"} />
              <span className="ellipsis" title={v.label}>{v.label}</span>
            </span>
            <div className="spacer" />
            <FunctionsMenu disabled={binary} onPick={insertAtCursor} />
            <button className="btn outline sm" style={{ fontWeight: 400 }} onClick={formatJson} disabled={binary}><Icon name="ph-brackets-curly" color="var(--muted)" />Format JSON</button>
            <button className="btn outline sm" style={{ fontWeight: 400 }} onClick={formatXml} disabled={binary}><Icon name="ph-code" color="var(--muted)" />Format XML</button>
            <button className="btn outline sm" style={{ fontWeight: 400 }} onClick={() => void loadFile()}><Icon name="ph-file-arrow-up" color="var(--muted)" />Load file…</button>
          </div>

          {binary ? (
            <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, background: "var(--bg)", border: "1px solid var(--line2)", borderRadius: 6 }}>
              <Icon name="ph-file-binary" size={32} color="var(--muted)" />
              <div style={{ fontWeight: 600 }}>{d.fileName ?? "Binary value"}</div>
              <div style={{ fontSize: 12, color: "var(--muted)" }}>{bytes(size)} sent as-is</div>
              <button className="btn sm" onClick={() => setD((x) => ({ ...x, valueBase64: undefined, fileName: undefined, value: "" }))}>Replace with text</button>
            </div>
          ) : (
            <div className="mono" style={{ flex: 1, minHeight: 0, overflow: "auto", background: "var(--bg)", border: "1px solid var(--accent)", boxShadow: "0 0 0 3px var(--accent-bg)", borderRadius: 6, padding: "10px 0", fontSize: 12.5, lineHeight: 1.7 }} onClick={() => taRef.current?.focus()}>
              <div style={{ display: "flex", minHeight: "100%" }}>
                <div style={{ width: 36, flex: "none", textAlign: "right", paddingRight: 14, color: "var(--faint)", userSelect: "none" }}>
                  {lines.map((_, i) => <div key={i} style={{ background: i + 1 === cursor.ln ? "var(--hover)" : undefined }}>{i + 1}</div>)}
                </div>
                <div style={{ position: "relative", flex: 1, display: "grid", minWidth: 0 }}>
                  <pre aria-hidden style={{ gridArea: "1/1", margin: 0, font: "inherit", whiteSpace: "pre", pointerEvents: "none", paddingRight: 16 }}>
                    {lines.map((toks, i) => (
                      <div key={i} style={{ background: i + 1 === cursor.ln ? "var(--hover)" : undefined }}>
                        {toks.length ? toks.map((t, j) => <span key={j} style={{ color: t.c }}>{t.t}</span>) : " "}
                      </div>
                    ))}
                  </pre>
                  <textarea
                    ref={taRef}
                    value={d.value}
                    spellCheck={false}
                    wrap="off"
                    placeholder="Message value — JSON, XML or text"
                    onChange={(e) => { setD((x) => ({ ...x, value: e.target.value })); trackCursor(); }}
                    onKeyUp={trackCursor}
                    onClick={trackCursor}
                    onKeyDown={(e) => {
                      if (e.key === "Tab") {
                        e.preventDefault();
                        const ta = e.currentTarget;
                        const s = ta.selectionStart;
                        const next = ta.value.slice(0, s) + "  " + ta.value.slice(ta.selectionEnd);
                        setD((x) => ({ ...x, value: next }));
                        requestAnimationFrame(() => ta.setSelectionRange(s + 2, s + 2));
                      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                        e.preventDefault();
                        void send();
                      }
                    }}
                    style={{ gridArea: "1/1", width: "100%", height: "100%", margin: 0, padding: 0, border: "none", outline: "none", resize: "none", background: "transparent", color: "transparent", caretColor: "var(--text)", font: "inherit", lineHeight: "inherit", whiteSpace: "pre", overflow: "hidden" }}
                  />
                </div>
              </div>
            </div>
          )}
          <div className="mono" style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--faint)" }}>
            <span>{binary ? "Binary" : `Ln ${cursor.ln}, Col ${cursor.col} · Spaces: 2 · Ctrl Enter sends`}</span>
            <span>UTF-8 · {n(size)} B</span>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="caps" style={{ flex: 1 }}>HEADERS</span>
              <button className="btn link xs" onClick={() => setD((x) => ({ ...x, headers: [...x.headers, { key: "", value: "" }] }))}><Icon name="ph-plus" />Add header</button>
            </div>
            {d.headers.length > 0 && (
              <div style={{ border: "1px solid var(--line)", borderRadius: 6, overflow: "hidden", maxHeight: 160, overflowY: "auto" }}>
                {d.headers.map((h, i) => (
                  <div key={i} className="mono" style={{ display: "grid", gridTemplateColumns: "220px minmax(0,1fr) 30px", alignItems: "center", borderBottom: "1px solid var(--line-soft)", fontSize: 12, height: 32 }}>
                    <input value={h.key} onChange={(e) => setHeader(i, { key: e.target.value })} placeholder="name" spellCheck={false} style={{ height: "100%", padding: "0 10px", border: "none", background: "transparent", outline: "none", color: "var(--syn-key)", font: "inherit" }} />
                    <input value={h.value} onChange={(e) => setHeader(i, { value: e.target.value })} placeholder="value" spellCheck={false} style={{ height: "100%", padding: "0 10px", border: "none", borderLeft: "1px solid var(--line-soft)", background: "transparent", outline: "none", font: "inherit" }} />
                    <i className="ph-light ph-x" style={{ color: "var(--faint)", fontSize: 12, cursor: "pointer", justifySelf: "center" }} onClick={() => setD((x) => ({ ...x, headers: x.headers.filter((_, j) => j !== i) }))} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div style={{ minHeight: 0, overflow: "auto", borderLeft: "1px solid var(--line)", padding: "14px 18px", display: "flex", flexDirection: "column", gap: 12, background: "var(--bg)" }}>
          <div className="caps">RECORD · OPTIONAL</div>
          <Field label="Key">
            <input className="input mono on-panel" value={d.key} onChange={(e) => setD((x) => ({ ...x, key: e.target.value }))} placeholder="null — partitioner spreads messages" spellCheck={false} />
          </Field>
          <Field label="Partition">
            <select className="input mono on-panel" value={d.partition ?? ""} onChange={(e) => setD((x) => ({ ...x, partition: e.target.value === "" ? null : Number(e.target.value) }))}>
              <option value="">Auto (by key hash, or spread)</option>
              {Array.from({ length: Math.max(partitions, d.partition != null ? d.partition + 1 : 0) }, (_, i) => <option key={i} value={i}>Partition {i}</option>)}
            </select>
          </Field>
          <div style={{ fontSize: 11.5, color: "var(--faint)", lineHeight: 1.45, marginTop: -4 }}>
            {partitions ? `${topic.trim()} has ${partitions} partition${partitions === 1 ? "" : "s"} (0–${partitions - 1}).` : "Pick a known topic to choose a partition."} Messages with the same key always go to the same partition.
          </div>
          <div style={{ height: 1, background: "var(--line)", margin: "4px 0" }} />
          <Field label="Send count">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", height: 30, border: "1px solid var(--line2)", borderRadius: 5, background: "var(--panel)" }}>
                <span onClick={() => setD((x) => ({ ...x, count: Math.max(1, x.count - 1) }))} style={{ width: 30, height: "100%", display: "grid", placeItems: "center", cursor: "pointer", color: "var(--muted)" }}><Icon name="ph-minus" /></span>
                <input className="mono" value={d.count} onChange={(e) => setD((x) => ({ ...x, count: Math.max(1, Math.min(10000, Number(e.target.value.replace(/\D/g, "")) || 1)) }))} style={{ width: 52, textAlign: "center", fontSize: 12.5, border: "none", borderLeft: "1px solid var(--line)", borderRight: "1px solid var(--line)", height: "100%", background: "transparent", outline: "none" }} />
                <span onClick={() => setD((x) => ({ ...x, count: Math.min(10000, x.count + 1) }))} style={{ width: 30, height: "100%", display: "grid", placeItems: "center", cursor: "pointer", color: "var(--muted)" }}><Icon name="ph-plus" /></span>
              </div>
              <span style={{ fontSize: 11.5, color: templated ? "var(--accent)" : "var(--faint)", lineHeight: 1.35 }}>
                {templated ? "Functions are filled in anew for every message" : "Same record, sent this many times"}
              </span>
            </div>
          </Field>
          <div style={{ marginTop: "auto", padding: 12, borderRadius: 6, border: "1px solid var(--line)", background: "var(--panel)", fontSize: 11.5, color: "var(--muted)", lineHeight: 1.5 }}>
            <Icon name="ph-info" /> Sent with acks=all. Functions such as <span className="mono">{"{{uuid}}"}</span> work in the value, key and header values. Save it as a draft to send it again later in one click.
          </div>
        </div>
      </div>

      <div style={{ height: 62, flex: "none", display: "flex", alignItems: "center", gap: 8, padding: "0 20px", borderTop: "1px solid var(--line)" }}>
        <div className="input" style={{ width: 320, height: 32 }}>
          <Icon name="ph-note-pencil" color="var(--muted)" />
          <select value={activeTemplate} onChange={(e) => applyTemplate(e.target.value)} disabled={!templates.length}>
            <option value="">{templates.length ? "Draft…" : "No drafts yet"}</option>
            {templates.map((t) => <option key={t.name} value={t.name}>{t.name}{t.topic ? ` → ${t.topic}` : ""}</option>)}
          </select>
        </div>
        {templateName === null ? (
          <button className="btn ghost" onClick={() => setTemplateName(activeTemplate)} disabled={binary}><Icon name="ph-floppy-disk" />{activeTemplate ? "Save draft" : "Save as draft"}</button>
        ) : (
          <div className="input" style={{ width: 240, height: 32, paddingRight: 4 }}>
            <input autoFocus value={templateName} onChange={(e) => setTemplateName(e.target.value)} placeholder="draft name" onKeyDown={(e) => { if (e.key === "Enter") void saveTemplate(); if (e.key === "Escape") { e.stopPropagation(); setTemplateName(null); } }} />
            <span className="input-btn" onClick={() => void saveTemplate()}>Save</span>
          </div>
        )}
        <div className="spacer" />
        {conn.env === "PROD" && <span style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--err)" }}><Icon name="ph-warning" />Target is a PROD cluster</span>}
        <button className="btn outline lg" style={{ marginLeft: 8 }} onClick={() => setOverlay(null)}>Cancel</button>
        <button className={`btn lg ${conn.env === "PROD" ? "prod" : "primary"}`} style={{ padding: "0 16px" }} onClick={() => void send()} disabled={sending || !topic.trim() || st?.state !== "connected"}>
          {sending ? <Spinner /> : <Icon name="ph-paper-plane-tilt" />}{d.count > 1 ? `Send ${d.count} messages` : "Send message"}
        </button>
      </div>
    </div>
  );
}

/** Picks a placeholder function to insert into the value. */
function FunctionsMenu({ disabled, onPick }: { disabled: boolean; onPick: (text: string) => void }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const popoverId = `ks-fn-popover-${uid}`;
  const anchorName = `--ks-fn-anchor-${uid}`;
  const nativePopover = typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");
  const nativeAnchor = typeof CSS !== "undefined" && CSS.supports("position-area: block-end");

  const [fallbackOpen, setFallbackOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const placeFallback = () => {
    const tr = triggerRef.current?.getBoundingClientRect();
    const pop = popoverRef.current;
    if (!tr || !pop) return;
    const gap = 4;
    const pad = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = pop.getBoundingClientRect();
    const pw = rect.width || Math.min(460, vw - pad * 2);
    const ph = rect.height || 340;
    let top = tr.bottom + gap;
    if (top + ph > vh - pad && tr.top - gap - ph >= pad) top = tr.top - gap - ph;
    top = Math.max(pad, Math.min(top, vh - pad - ph));
    let left = tr.left;
    if (left + pw > vw - pad && tr.right - pw >= pad) left = tr.right - pw;
    left = Math.max(pad, Math.min(left, vw - pad - pw));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  };

  // Fallback viewport positioning for webviews without CSS Anchor Positioning.
  useEffect(() => {
    if (!nativePopover || nativeAnchor) return;
    const pop = popoverRef.current;
    if (!pop) return;
    const onBeforeToggle = (e: Event) => {
      if ((e as ToggleEvent).newState === "open") placeFallback();
    };
    const onToggle = (e: Event) => {
      const open = (e as ToggleEvent).newState === "open";
      if (open) {
        placeFallback();
        window.addEventListener("resize", placeFallback);
      } else {
        window.removeEventListener("resize", placeFallback);
      }
    };
    pop.addEventListener("beforetoggle", onBeforeToggle);
    pop.addEventListener("toggle", onToggle);
    return () => {
      pop.removeEventListener("beforetoggle", onBeforeToggle);
      pop.removeEventListener("toggle", onToggle);
      window.removeEventListener("resize", placeFallback);
    };
  }, [nativePopover, nativeAnchor]);

  // Fallback toggle/light-dismiss for older webviews without the Popover API.
  useEffect(() => {
    if (nativePopover || !fallbackOpen) return;
    placeFallback();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!popoverRef.current?.contains(t) && !triggerRef.current?.contains(t)) setFallbackOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFallbackOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", placeFallback);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", placeFallback);
    };
  }, [nativePopover, fallbackOpen]);

  useEffect(() => {
    if (!disabled) return;
    if (nativePopover) {
      try {
        if (popoverRef.current?.matches(":popover-open")) popoverRef.current.hidePopover();
      } catch {
        // ignore if unsupported
      }
    } else {
      setFallbackOpen(false);
    }
  }, [disabled, nativePopover]);

  const close = () => {
    if (nativePopover) popoverRef.current?.hidePopover();
    else setFallbackOpen(false);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="btn outline sm"
        style={{ fontWeight: 400, ...(nativeAnchor ? ({ anchorName } as CSSProperties) : undefined) }}
        popoverTarget={nativePopover ? popoverId : undefined}
        onClick={nativePopover ? undefined : () => setFallbackOpen((v) => !v)}
        disabled={disabled}
      >
        <Icon name="ph-function" color="var(--muted)" />Functions<Icon name="ph-caret-down" color="var(--faint)" />
      </button>
      <div
        ref={popoverRef}
        id={popoverId}
        popover="auto"
        className={`popover anchored-popover${!nativePopover && fallbackOpen ? " is-open" : ""}`}
        style={{ width: "min(460px, calc(100vw - 24px))", ...(nativeAnchor ? ({ positionAnchor: anchorName } as CSSProperties) : undefined) }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <div style={{ padding: "6px 10px 8px", fontSize: 11.5, color: "var(--muted)", lineHeight: 1.45 }}>
            Filled in separately for every message sent. Also work in the key and header values.
          </div>
          {GEN_FUNCTIONS.map((f) => (
            <button
              key={f.name}
              type="button"
              className="menu-item"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { onPick(f.insert); close(); }}
            >
              <span className="mono ellipsis" style={{ fontSize: 12, color: "var(--syn-key)" }}>{f.insert}</span>
              <span style={{ marginLeft: "auto", paddingLeft: 12, fontSize: 11.5, color: "var(--faint)", flex: "none" }}>{f.description}</span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
