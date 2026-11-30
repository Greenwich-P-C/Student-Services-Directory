"use client";

import { useEffect, useRef, useState } from "react";
import type { MediaSlot } from "@/lib/listings/media";

const SLOT_CONFIG: Record<MediaSlot, { width: number; height: number; previewMaxWidth: number }> = {
  logo: { width: 256, height: 256, previewMaxWidth: 160 },
  banner: { width: 960, height: 300, previewMaxWidth: 420 },
  tile: { width: 800, height: 600, previewMaxWidth: 320 },
};

export function ImageCropUploader({
  slot,
  fieldName,
  label,
  hint,
  initialMediaId,
  listingId,
  onUploadingChange,
}: {
  slot: MediaSlot;
  fieldName: "logoMediaId" | "bannerMediaId" | "tileMediaId";
  label: string;
  hint: string;
  initialMediaId: string | null;
  listingId?: string | null;
  onUploadingChange?: (uploading: boolean) => void;
}) {
  const cfg = SLOT_CONFIG[slot];
  const [mediaId, setMediaId] = useState<string | null>(initialMediaId);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ pointerX: number; pointerY: number; startX: number; startY: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    };
  }, [sourceUrl]);

  function onFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setError(null);
    setStatus(null);
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setError("Choose a PNG, JPEG or WebP image.");
      return;
    }
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    const url = URL.createObjectURL(file);
    setSourceUrl(url);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    setNaturalSize(null);
  }

  function clampOffset(nextX: number, nextY: number, z: number): { x: number; y: number } {
    const vp = viewportRef.current;
    if (!vp || !naturalSize) return { x: nextX, y: nextY };
    const vpW = vp.clientWidth;
    const vpH = vp.clientHeight;
    const baseScale = Math.max(vpW / naturalSize.w, vpH / naturalSize.h);
    const drawW = naturalSize.w * baseScale * z;
    const drawH = naturalSize.h * baseScale * z;
    const maxX = Math.max(0, (drawW - vpW) / 2);
    const maxY = Math.max(0, (drawH - vpH) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, nextX)),
      y: Math.max(-maxY, Math.min(maxY, nextY)),
    };
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragStartRef.current = { pointerX: e.clientX, pointerY: e.clientY, startX: offset.x, startY: offset.y };
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragging || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.pointerX;
    const dy = e.clientY - dragStartRef.current.pointerY;
    setOffset(clampOffset(dragStartRef.current.startX + dx, dragStartRef.current.startY + dy, zoom));
  }

  function onPointerUp() {
    setDragging(false);
    dragStartRef.current = null;
  }

  async function handleCropAndUpload() {
    const img = imgRef.current;
    const vp = viewportRef.current;
    if (!img || !vp || !naturalSize) return;
    setUploading(true);
    onUploadingChange?.(true);
    setError(null);
    setStatus(null);
    try {
      const vpW = vp.clientWidth || cfg.previewMaxWidth;
      const vpH = vp.clientHeight || (cfg.previewMaxWidth * cfg.height) / cfg.width;
      const baseScale = Math.max(vpW / naturalSize.w, vpH / naturalSize.h);
      const scale = baseScale * zoom;
      const drawW = naturalSize.w * scale;
      const drawH = naturalSize.h * scale;
      const imgLeft = (vpW - drawW) / 2 + offset.x;
      const imgTop = (vpH - drawH) / 2 + offset.y;

      const srcX = -imgLeft / scale;
      const srcY = -imgTop / scale;
      const srcW = vpW / scale;
      const srcH = vpH / scale;

      const canvas = document.createElement("canvas");
      canvas.width = cfg.width;
      canvas.height = cfg.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas is unavailable in this browser.");
      ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, cfg.width, cfg.height);

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("Could not encode image."))),
          "image/webp",
          0.9,
        );
      });

      const params = new URLSearchParams({ slot });
      if (listingId) params.set("listingId", listingId);
      const res = await fetch(`/api/media/upload?${params.toString()}`, {
        method: "POST",
        headers: { "content-type": blob.type || "image/webp" },
        body: blob,
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; id?: string; error?: string } | null;
      if (!res.ok || !data?.id) {
        throw new Error(data?.error ?? "Upload failed.");
      }
      setMediaId(data.id);
      if (sourceUrl) URL.revokeObjectURL(sourceUrl);
      setSourceUrl(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setStatus("Uploaded and optimised.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
      onUploadingChange?.(false);
    }
  }

  function cancelCrop() {
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    setSourceUrl(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  return (
    <div className="field" data-testid={`media-slot-${slot}`}>
      <input type="hidden" name={fieldName} value={mediaId ?? ""} />
      <label htmlFor={`file-${slot}`}>{label}</label>
      <p className="hint" style={{ marginTop: 0 }}>
        {hint}
      </p>

      {mediaId && !sourceUrl && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 8 }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- dynamic authenticated media preview */}
          <img
            src={`/api/media/${mediaId}`}
            alt={`${label} preview`}
            style={{
              maxWidth: cfg.previewMaxWidth,
              width: "100%",
              aspectRatio: `${cfg.width} / ${cfg.height}`,
              objectFit: "cover",
              borderRadius: 8,
              border: "1px solid var(--border, #d4dae3)",
            }}
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setMediaId(null);
              setStatus(null);
            }}
          >
            Remove
          </button>
        </div>
      )}

      <input
        ref={fileInputRef}
        id={`file-${slot}`}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={onFileSelected}
      />

      {sourceUrl && (
        <div className="box stack" style={{ marginTop: 8, padding: 12 }}>
          <p className="hint" style={{ margin: 0 }}>
            Drag to reposition, adjust zoom, then click <strong>Crop &amp; upload</strong>.
          </p>
          <div
            ref={viewportRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            style={{
              position: "relative",
              overflow: "hidden",
              width: "100%",
              maxWidth: cfg.previewMaxWidth,
              aspectRatio: `${cfg.width} / ${cfg.height}`,
              borderRadius: 8,
              border: "2px solid var(--accent, #1e4b8f)",
              background: "#111",
              cursor: dragging ? "grabbing" : "grab",
              touchAction: "none",
              userSelect: "none",
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- local object URL for interactive crop */}
            <img
              ref={imgRef}
              src={sourceUrl}
              alt="Crop preview"
              draggable={false}
              onLoad={(e) => {
                setNaturalSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
              }}
              style={{
                position: "absolute",
                top: "50%",
                left: "50%",
                transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
                minWidth: "100%",
                minHeight: "100%",
                maxWidth: "none",
                width: naturalSize && naturalSize.w / naturalSize.h > cfg.width / cfg.height ? "auto" : "100%",
                height: naturalSize && naturalSize.w / naturalSize.h > cfg.width / cfg.height ? "100%" : "auto",
                pointerEvents: "none",
              }}
            />
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <label htmlFor={`zoom-${slot}`} style={{ fontSize: "0.9rem" }}>
              Zoom
            </label>
            <input
              id={`zoom-${slot}`}
              type="range"
              min={1}
              max={3}
              step={0.05}
              value={zoom}
              onChange={(e) => {
                const nextZoom = Number(e.target.value);
                setZoom(nextZoom);
                setOffset((prev) => clampOffset(prev.x, prev.y, nextZoom));
              }}
            />
            <button type="button" className="btn" disabled={uploading || !naturalSize} onClick={handleCropAndUpload}>
              {uploading ? "Uploading…" : "Crop & upload"}
            </button>
            <button type="button" className="btn btn-secondary" disabled={uploading} onClick={cancelCrop}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {status && <p className="hint" style={{ color: "var(--ok, #165e4c)" }}>{status}</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  );
}
