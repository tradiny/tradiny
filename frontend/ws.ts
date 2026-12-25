/*
 * This software is licensed under a dual-license model:
 * 1. Under the Affero General Public License (AGPL) for open-source use.
 * 2. With additional terms tailored to individual users (e.g., traders and investors):
 *
 *    - Individual users may use this software for personal profit (e.g., trading/investing)
 *      without releasing proprietary strategies.
 *
 *    - Redistribution, public tools, or commercial use require compliance with AGPL
 *      or a commercial license. Contact: license@tradiny.com
 *
 * For full details, see the LICENSE.md file in the root directory of this project.
 */

import type { BackendMessage } from "./types/backend";

type MessageHandler = (message: BackendMessage) => void;

/** Reconnect delay when the socket drops without a clean close. */
const RECONNECT_DELAY_MS = 5000;

/**
 * A self-healing WebSocket connection.
 *
 * Messages sent before the socket is open are buffered and flushed on
 * connect, and an unclean close schedules a reconnect.
 */
export class WebSocketManager {
  private url: string;
  private websocket: WebSocket | null = null;
  private handler: MessageHandler | null = null;
  private queue: string[] = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** True once close() is called deliberately, so onclose stays quiet. */
  private closedByUser = false;

  constructor(url: string, onopen: () => void) {
    this.url = url;
    this.connect(onopen);
  }

  /** Establishes the WebSocket connection. */
  private connect(onopen: () => void): void {
    this.closedByUser = false;
    this.websocket = new WebSocket(this.url);

    this.websocket.onopen = (): void => {
      onopen();

      for (const message of this.queue) {
        this.sendMessage(message);
      }
      this.queue = [];
    };

    this.websocket.onerror = (error: Event): void => {
      console.error("WebSocket error:", error);
      alert(`Cannot connect: ${this.url}`);
    };

    this.websocket.onclose = (event: CloseEvent): void => {
      console.log("WebSocket connection closed:", event);
      if (!event.wasClean && !this.closedByUser) {
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.connect(onopen);
        }, RECONNECT_DELAY_MS);
      }
    };
  }

  /** Sends a message, buffering it if the socket is not open yet. */
  sendMessage(message: string): void {
    if (this.websocket?.readyState === WebSocket.OPEN) {
      this.websocket.send(message);
    } else {
      this.queue.push(message);
    }
  }

  /**
   * Registers the incoming-message handler. Passing `handler` binds it; calling
   * this with no argument re-binds the previously registered one after a
   * reconnect has replaced the underlying socket.
   */
  onMessage(handler?: MessageHandler): void {
    if (handler) {
      this.handler = handler;
    }
    if (!this.handler || !this.websocket) {
      return;
    }
    this.websocket.onmessage = (event: MessageEvent<string>): void => {
      const parsed: unknown = JSON.parse(event.data);
      if (this.handler) {
        this.handler(parsed as BackendMessage);
      }
    };
  }

  /** Closes the connection without triggering an automatic reconnect. */
  close(): void {
    this.closedByUser = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.websocket?.close();
  }
}
