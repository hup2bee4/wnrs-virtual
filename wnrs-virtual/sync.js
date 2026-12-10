/**
 * Virtual Room Sync & Sealed Note Utilities
 * - Deterministic seeded shuffling so any players using the same Room Code share identical deck order
 * - Instant BroadcastChannel sync (local multi-tab)
 * - Optional PeerJS (WebRTC P2P) live sync across devices with graceful offline fallback
 * - Client-side sealed Final Card note encoding/decoding via URL hash
 */

(function (global) {
const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateRoomCode(length = 4) {
  let code = "";
  for (let i = 0; i < length; i++) {
    code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return code;
}

function normalizeRoomCode(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 8);
}

/** Convert string seed to 32-bit integer hash (FNV-1a) */
function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Mulberry32 deterministic PRNG */
function createSeededRng(seedStr) {
  let a = hashString(String(seedStr));
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithSeed(items, seedStr) {
  const arr = items.slice();
  const rng = createSeededRng(seedStr);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Sealed Note UTF-8 safe Base64URL codec */
function encodeSealedNote(payload) {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeSealedNote(token) {
  try {
    let base64 = token.replace(/-/g, "+").replace(/_/g, "/");
    while (base64.length % 4) base64 += "=";
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed.message !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * RoomSync manages BroadcastChannel + optional PeerJS WebRTC synchronization.
 */
class RoomSync {
  constructor({ onStateReceived, onStatusChange, onPeersChange }) {
    this.onStateReceived = onStateReceived;
    this.onStatusChange = onStatusChange;
    this.onPeersChange = onPeersChange;

    this.roomCode = null;
    this.role = null; // 'host' | 'guest'
    this.clientId = Math.random().toString(36).slice(2, 10);
    this.channel = null;
    this.peer = null;
    this.connections = new Map(); // peerId -> DataConnection
    this.status = "solo"; // 'solo' | 'connecting' | 'live' | 'seeded'
    this.lastState = null;
  }

  _setStatus(status, detail = "") {
    this.status = status;
    if (this.onStatusChange) this.onStatusChange(status, detail);
  }

  _emitPeerCount() {
    if (this.onPeersChange) {
      // Total people = self + active connections
      this.onPeersChange(this.connections.size + 1);
    }
  }

  disconnect() {
    if (this.channel) {
      try {
        this.channel.close();
      } catch {
        // ignore
      }
      this.channel = null;
    }
    for (const conn of this.connections.values()) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
    this.connections.clear();
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
    this.roomCode = null;
    this.role = null;
    this._setStatus("solo", "");
    this._emitPeerCount();
  }

  _setupBroadcastChannel(code) {
    if (typeof BroadcastChannel === "undefined") return;
    this.channel = new BroadcastChannel(`wnrs-room-${code}`);
    this.channel.onmessage = (event) => {
      const msg = event.data;
      if (!msg || msg.sender === this.clientId) return;
      if (msg.type === "STATE_SYNC" && msg.state) {
        this.lastState = msg.state;
        this.onStateReceived(msg.state);
      } else if (msg.type === "REQUEST_STATE" && this.role === "host" && this.lastState) {
        this.channel.postMessage({
          type: "STATE_SYNC",
          sender: this.clientId,
          state: this.lastState,
        });
      }
    };
  }

  host(code, initialState) {
    this.disconnect();
    const normalized = normalizeRoomCode(code) || generateRoomCode();
    this.roomCode = normalized;
    this.role = "host";
    this.lastState = initialState;

    this._setupBroadcastChannel(normalized);
    this._setStatus("connecting", "Opening room…");

    // Attempt optional PeerJS live room if loaded & online
    if (typeof window.Peer === "function") {
      try {
        const peerId = `wnrs-room-v1-${normalized}`;
        const peer = new window.Peer(peerId, { debug: 0 });
        this.peer = peer;

        const fallbackTimer = setTimeout(() => {
          if (this.status === "connecting") {
            this._setStatus("seeded", "Shared deck code active");
          }
        }, 4500);

        peer.on("open", () => {
          clearTimeout(fallbackTimer);
          this._setStatus("live", "Live room ready — share code with friends");
          this._emitPeerCount();
        });

        peer.on("connection", (conn) => {
          this.connections.set(conn.peer, conn);
          conn.on("open", () => {
            this._emitPeerCount();
            if (this.lastState) {
              conn.send({ type: "STATE_SYNC", sender: this.clientId, state: this.lastState });
            }
          });
          conn.on("data", (msg) => {
            if (!msg || msg.sender === this.clientId) return;
            if (msg.type === "STATE_SYNC" && msg.state) {
              this.lastState = msg.state;
              this.onStateReceived(msg.state);
              // Relay to all other guests
              for (const [id, c] of this.connections.entries()) {
                if (id !== conn.peer && c.open) {
                  c.send(msg);
                }
              }
            }
          });
          conn.on("close", () => {
            this.connections.delete(conn.peer);
            this._emitPeerCount();
          });
          conn.on("error", () => {
            this.connections.delete(conn.peer);
            this._emitPeerCount();
          });
        });

        peer.on("error", () => {
          clearTimeout(fallbackTimer);
          this._setStatus("seeded", "Shared deck code active");
        });
      } catch {
        this._setStatus("seeded", "Shared deck code active");
      }
    } else {
      this._setStatus("seeded", "Shared deck code active");
    }

    return normalized;
  }

  join(code) {
    this.disconnect();
    const normalized = normalizeRoomCode(code);
    if (!normalized) return null;
    this.roomCode = normalized;
    this.role = "guest";

    this._setupBroadcastChannel(normalized);
    if (this.channel) {
      this.channel.postMessage({ type: "REQUEST_STATE", sender: this.clientId });
    }

    this._setStatus("connecting", `Joining ${normalized}…`);

    if (typeof window.Peer === "function") {
      try {
        const peer = new window.Peer(undefined, { debug: 0 });
        this.peer = peer;

        const fallbackTimer = setTimeout(() => {
          if (this.status === "connecting") {
            this._setStatus("seeded", "Synced deck order (no live host found)");
          }
        }, 5000);

        peer.on("open", () => {
          const hostId = `wnrs-room-v1-${normalized}`;
          const conn = peer.connect(hostId, { reliable: true });
          this.connections.set(hostId, conn);

          conn.on("open", () => {
            clearTimeout(fallbackTimer);
            this._setStatus("live", "Connected live");
            this._emitPeerCount();
          });

          conn.on("data", (msg) => {
            if (!msg || msg.sender === this.clientId) return;
            if (msg.type === "STATE_SYNC" && msg.state) {
              this.lastState = msg.state;
              this.onStateReceived(msg.state);
            }
          });

          conn.on("close", () => {
            this.connections.delete(hostId);
            this._emitPeerCount();
            this._setStatus("seeded", "Host disconnected — deck stays synced");
          });

          conn.on("error", () => {
            clearTimeout(fallbackTimer);
            this.connections.delete(hostId);
            this._setStatus("seeded", "Synced deck order active");
          });
        });

        peer.on("error", () => {
          clearTimeout(fallbackTimer);
          this._setStatus("seeded", "Synced deck order active");
        });
      } catch {
        this._setStatus("seeded", "Synced deck order active");
      }
    } else {
      this._setStatus("seeded", "Synced deck order active");
    }

    return normalized;
  }

  broadcast(state) {
    this.lastState = state;
    if (!this.roomCode) return;
    const payload = { type: "STATE_SYNC", sender: this.clientId, state };

    if (this.channel) {
      try {
        this.channel.postMessage(payload);
      } catch {
        // ignore
      }
    }

    for (const conn of this.connections.values()) {
      if (conn.open) {
        try {
          conn.send(payload);
        } catch {
          // ignore
        }
      }
    }
  }
}

global.WNRS_SYNC = {
  generateRoomCode,
  normalizeRoomCode,
  createSeededRng,
  shuffleWithSeed,
  encodeSealedNote,
  decodeSealedNote,
  RoomSync,
};
})(window);
