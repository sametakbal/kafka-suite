import { useEffect, useId, useRef, useState } from "react";
import { useApp } from "../../state";
import { openExternalUrl } from "../../lib/rpc";
import { Icon } from "../ui";

function formatPublishedDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Renders GitHub release notes safely as plain text paragraphs and bullet items (no HTML). */
function ReleaseNotes({ body }: { body: string }) {
  const lines = body.split(/\r?\n/);
  const blocks: { kind: "heading" | "bullet" | "text"; text: string }[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#{1,6}\s+/.test(line)) {
      blocks.push({ kind: "heading", text: line.replace(/^#{1,6}\s+/, "") });
    } else if (/^[-*+]\s+/.test(line)) {
      blocks.push({ kind: "bullet", text: line.replace(/^[-*+]\s+/, "") });
    } else {
      blocks.push({ kind: "text", text: line });
    }
  }
  if (!blocks.length) {
    return <p style={{ margin: 0, fontSize: 12.5, color: "var(--muted)" }}>No release notes were provided for this release.</p>;
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12.5, lineHeight: 1.55, color: "var(--muted)" }}>
      {blocks.map((b, i) => {
        if (b.kind === "heading") {
          return <div key={i} style={{ fontSize: 12, fontWeight: 600, color: "var(--text)", marginTop: i > 0 ? 6 : 0 }}>{b.text}</div>;
        }
        if (b.kind === "bullet") {
          return (
            <div key={i} style={{ display: "flex", gap: 8, paddingLeft: 4 }}>
              <span style={{ color: "var(--accent)", flex: "none" }}>•</span>
              <span style={{ minWidth: 0, wordBreak: "break-word" }}>{b.text}</span>
            </div>
          );
        }
        return <p key={i} style={{ margin: 0, wordBreak: "break-word" }}>{b.text}</p>;
      })}
    </div>
  );
}

export default function UpdateDialog() {
  const release = useApp((s) => s.availableUpdate);
  const { setOverlay, skipUpdateVersion, showToast } = useApp.getState();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const formId = useId();
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !release) return;

    if (!dialog.open) {
      dialog.showModal();
    }

    const onClose = () => {
      const action = dialog.returnValue;
      dialog.returnValue = "";
      if (action === "skip") {
        void skipUpdateVersion(release.version);
      }
      if (useApp.getState().overlay?.kind === "update") {
        setOverlay(null);
      }
    };
    dialog.addEventListener("close", onClose);

    // Light-dismiss fallback for WebKit/browsers that do not yet support <dialog closedby="any">.
    let cleanupLightDismiss: (() => void) | undefined;
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      const outside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = outside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && outside(e)) dialog.close("dismiss");
        pressedOutside = false;
      };
      dialog.addEventListener("pointerdown", onPointerDown);
      dialog.addEventListener("pointerup", onPointerUp);
      cleanupLightDismiss = () => {
        dialog.removeEventListener("pointerdown", onPointerDown);
        dialog.removeEventListener("pointerup", onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener("close", onClose);
      cleanupLightDismiss?.();
      if (dialog.open) dialog.close();
    };
  }, [release, setOverlay, skipUpdateVersion]);

  if (!release) return null;

  const published = formatPublishedDate(release.publishedAt);

  const download = async () => {
    if (opening) return;
    setOpening(true);
    try {
      await openExternalUrl(release.url);
      dialogRef.current?.close("download");
    } catch (e) {
      showToast({
        tone: "err",
        title: "Could not open release page",
        sub: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setOpening(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="ks-dialog"
      style={{ width: 540 }}
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div style={{ height: 56, flex: "none", display: "flex", alignItems: "center", gap: 10, padding: "0 12px 0 22px", borderBottom: "1px solid var(--line)" }}>
        <Icon name="ph-arrow-circle-up" size={20} color="var(--accent)" />
        <h1 id={titleId} style={{ margin: 0, fontSize: 15, fontWeight: 600, flex: 1 }}>
          New version available
        </h1>
        <button type="submit" form={formId} value="close" className="icon-btn" aria-label="Close">
          <Icon name="ph-x" />
        </button>
      </div>

      <div style={{ padding: "18px 22px", display: "flex", flexDirection: "column", gap: 14, overflow: "auto" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", borderRadius: 7, background: "var(--accent-bg)", border: "1px solid var(--accent-line)" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13.5, fontWeight: 600 }}>{release.name}</div>
            <div className="mono" style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span>v{__APP_VERSION__}</span>
              <Icon name="ph-arrow-right" size={12} color="var(--faint)" />
              <span style={{ color: "var(--accent)", fontWeight: 600 }}>v{release.version}</span>
              {published && (
                <>
                  <span style={{ color: "var(--faint)" }}>·</span>
                  <span>{published}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span className="caps">WHAT&apos;S NEW</span>
          <div style={{ maxHeight: 240, overflow: "auto", padding: "12px 14px", borderRadius: 7, background: "var(--bg)", border: "1px solid var(--line)" }}>
            <ReleaseNotes body={release.body} />
          </div>
        </div>
      </div>

      <form id={formId} method="dialog" className="modal-foot">
        <button type="submit" value="skip" className="btn ghost sm">
          Skip v{release.version}
        </button>
        <div className="spacer" />
        <button type="submit" value="later" className="btn outline lg">
          Remind me later
        </button>
        <button type="button" className="btn primary lg" autoFocus disabled={opening} onClick={() => void download()}>
          <Icon name="ph-download-simple" />
          Download release
        </button>
      </form>
    </dialog>
  );
}
