"use client";

import { useId, useRef, useState, type MouseEvent } from "react";

export function MapLink({ location, lightboxOnMobile = false }: { location: string; lightboxOnMobile?: boolean }) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLAnchorElement>(null);
  const [open, setOpen] = useState(false);
  const query = /\b(?:NSW|Australia)\b/i.test(location) ? location : `${location}, NSW`;
  const url = `https://www.google.com/maps/search/?${new URLSearchParams({ api: "1", query })}`;

  function showMap(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!lightboxOnMobile && (
      window.matchMedia("(pointer: coarse)").matches || /Android|iPhone|iPad|iPod/.test(navigator.userAgent)
    )) return;
    if (!dialog.current?.showModal) return;
    event.preventDefault();
    dialog.current.showModal();
    setOpen(true);
  }

  return (
    <>
      <a ref={trigger} href={url} referrerPolicy="no-referrer" onClick={showMap}>{location}</a>
      <dialog
        ref={dialog}
        className="map-dialog"
        aria-labelledby={titleId}
        onClose={() => {
          setOpen(false);
          trigger.current?.focus();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div className="map-dialog-content">
          <div className="map-dialog-head">
            <h2 id={titleId}>{location}</h2>
            <form method="dialog"><button className="btn btn-secondary btn-small">Close</button></form>
          </div>
          {open && (
            <iframe
              title={`Google Maps for ${location}`}
              src={`https://www.google.com/maps?${new URLSearchParams({ q: query, output: "embed" })}`}
              referrerPolicy="no-referrer"
            />
          )}
          <a href={url} target="_blank" rel="noopener noreferrer">Open in Google Maps ↗</a>
        </div>
      </dialog>
    </>
  );
}
