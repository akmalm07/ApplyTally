import { useEffect, useRef } from "react";
import { money } from "./session.js";

export interface Receipt {
  kind: "credits" | "card";
  /** Credits added, in cents; 0 for a saved card. */
  amountCents: number;
  balanceCents: number;
  /** "Visa ···· 4242" for a saved card. */
  card: string;
  reference: string;
  at: Date;
}

// Paper chads and punched holes in the form's inks, falling over the page.
const inks = ["#1c2a6b", "#2140b8", "#f6d84a", "#f2b8c6", "#c4312a", "#fbf9f1"];

interface Piece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  spin: number;
  angle: number;
  flip: number;
  ink: string;
  round: boolean;
}

/** Throws confetti over the page for about three seconds. */
export function launchConfetti() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const canvas = document.createElement("canvas");
  canvas.className = "confetti";
  canvas.setAttribute("aria-hidden", "true");
  document.body.append(canvas);
  // As a popover the canvas joins the top layer above an open dialog.
  if ("showPopover" in canvas) {
    canvas.popover = "manual";
    canvas.showPopover();
  }
  const context = canvas.getContext("2d");
  if (!context) {
    canvas.remove();
    return;
  }
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const resize = () => {
    canvas.width = innerWidth * ratio;
    canvas.height = innerHeight * ratio;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
  };
  resize();
  addEventListener("resize", resize);

  const count = Math.min(170, Math.round(innerWidth / 6));
  const pieces: Piece[] = Array.from({ length: count }, (_, index) => {
    // Two bursts from the upper corners, plus a few drifting from the top.
    const side = index % 3;
    const fromLeft = side === 0;
    const burst = side !== 2;
    return {
      x: burst
        ? fromLeft
          ? -10
          : innerWidth + 10
        : Math.random() * innerWidth,
      y: burst ? innerHeight * (0.25 + Math.random() * 0.2) : -20,
      vx: burst
        ? (fromLeft ? 1 : -1) * (5 + Math.random() * 9)
        : (Math.random() - 0.5) * 2,
      vy: burst ? -(7 + Math.random() * 8) : 1 + Math.random() * 2,
      size: 6 + Math.random() * 7,
      spin: (Math.random() - 0.5) * 0.3,
      angle: Math.random() * Math.PI,
      flip: Math.random() * Math.PI,
      ink: inks[index % inks.length]!,
      round: index % 5 === 0,
    };
  });

  const started = performance.now();
  const duration = 3200;
  let last = started;
  const frame = (now: number) => {
    const step = Math.min((now - last) / 16.7, 3);
    last = now;
    const elapsed = now - started;
    context.clearRect(0, 0, innerWidth, innerHeight);
    context.globalAlpha =
      elapsed > duration - 700 ? Math.max(0, (duration - elapsed) / 700) : 1;
    for (const piece of pieces) {
      piece.vy += 0.32 * step;
      piece.vx *= 0.985 ** step;
      piece.vy = Math.min(piece.vy, 5.5);
      piece.x += piece.vx * step + Math.sin(piece.flip) * 0.6;
      piece.y += piece.vy * step;
      piece.angle += piece.spin * step;
      piece.flip += 0.12 * step;
      context.save();
      context.translate(piece.x, piece.y);
      context.rotate(piece.angle);
      context.scale(1, Math.cos(piece.flip));
      context.fillStyle = piece.ink;
      if (piece.ink === "#fbf9f1") {
        context.strokeStyle = "#9aa3c7";
        context.lineWidth = 1;
      }
      if (piece.round) {
        context.beginPath();
        context.arc(0, 0, piece.size / 2.6, 0, Math.PI * 2);
        context.fill();
        if (piece.ink === "#fbf9f1") context.stroke();
      } else {
        context.fillRect(
          -piece.size / 2,
          -piece.size / 4,
          piece.size,
          piece.size / 2,
        );
        if (piece.ink === "#fbf9f1")
          context.strokeRect(
            -piece.size / 2,
            -piece.size / 4,
            piece.size,
            piece.size / 2,
          );
      }
      context.restore();
    }
    if (elapsed < duration) requestAnimationFrame(frame);
    else {
      removeEventListener("resize", resize);
      canvas.remove();
    }
  };
  requestAnimationFrame(frame);
}

/** A receipt shown as a modal after a payment or a saved card. */
export function PaymentConfirmation({
  receipt,
  onClose,
}: {
  receipt: Receipt;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) {
      node.showModal();
      launchConfetti();
    }
  }, []);
  const credits = receipt.kind === "credits";
  const date = receipt.at.toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <dialog
      ref={dialog}
      className="receipt"
      aria-labelledby="receipt-title"
      onClose={onClose}
    >
      <p className="receipt-stamp" aria-hidden="true">
        {credits ? "Paid" : "On file"}
      </p>
      <h2 id="receipt-title">{credits ? "Payment received" : "Card saved"}</h2>
      <p className="receipt-lede">
        {credits
          ? `${money(receipt.amountCents)} in credits is on your account and ready to use.`
          : "Applications you approve after your credits run out are billed to this card monthly."}
      </p>
      <dl className="fee-lines receipt-lines">
        {credits ? (
          <>
            <div>
              <dt>Credits added</dt>
              <dd>{money(receipt.amountCents)}</dd>
            </div>
            <div>
              <dt>Credit balance</dt>
              <dd>{money(receipt.balanceCents)}</dd>
            </div>
          </>
        ) : (
          <>
            <div>
              <dt>Card</dt>
              <dd>{receipt.card}</dd>
            </div>
            <div>
              <dt>Charged today</dt>
              <dd>$0.00</dd>
            </div>
            <div>
              <dt>Monthly spending limit</dt>
              <dd>$20.00</dd>
            </div>
          </>
        )}
        <div>
          <dt>Date</dt>
          <dd>{date}</dd>
        </div>
        <div>
          <dt>Reference</dt>
          <dd className="typed">{receipt.reference}</dd>
        </div>
      </dl>
      <form method="dialog" className="receipt-actions">
        <button className="ink-button" type="submit" autoFocus>
          Back to account
        </button>
      </form>
    </dialog>
  );
}
