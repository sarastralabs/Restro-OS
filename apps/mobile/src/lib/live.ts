import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { io } from "socket.io-client";
import { getToken } from "./api";
import { API_URL } from "./config";

/** Refetch whenever the outlet changes (new order, kitchen ready, guest request) or the app returns to the foreground. */
export function useLive(onChange: () => void) {
  const cb = useRef(onChange);
  cb.current = onChange;

  useEffect(() => {
    const socket = io(API_URL, { path: "/live", auth: { token: getToken() }, transports: ["websocket"] });
    socket.on("live", () => cb.current());
    socket.io.on("reconnect", () => cb.current());
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") cb.current();
    });
    return () => {
      socket.disconnect();
      sub.remove();
    };
  }, []);
}
