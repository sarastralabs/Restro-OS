"use client";

import { useEffect, useRef } from "react";
import { io } from "socket.io-client";
import type { LiveEvent } from "@ros/shared";
import { API_BASE, getSession } from "./api";

/**
 * Subscribes to live updates. Staff connect with their session token; guests with the table QR token.
 * Handlers usually just refetch. Also refetches on reconnect, in case events were missed.
 */
export function useLive(onEvent: (e: LiveEvent) => void, opts: { qrToken?: string } = {}) {
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    const auth = opts.qrToken ? { qrToken: opts.qrToken } : { token: getSession()?.token };
    const socket = io(API_BASE, { path: "/live", auth, transports: ["websocket"] });
    socket.on("live", (e: LiveEvent) => handler.current(e));
    socket.io.on("reconnect", () => handler.current({ kind: "order", outletId: "" }));
    return () => {
      socket.disconnect();
    };
  }, [opts.qrToken]);
}

/** A short beep for new tickets and guest requests (no audio file needed). */
export function beep() {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.value = 0.08;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
  } catch {
    // Audio is optional.
  }
}
