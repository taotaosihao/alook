const CONNECT_LIMIT_MS = 8_000

/** Opens a WebSocket to a speech service, which needs a key that browsers must not see. */
export async function openProviderSocket(address: string, headers: Record<string, string>): Promise<WebSocket> {
  const late = new AbortController()
  // Only for connecting: the signal would also end an open connection.
  const limit = setTimeout(() => { late.abort() }, CONNECT_LIMIT_MS)
  const response = await fetch(address.replace(/^ws/, "http"), { headers: { ...headers, Upgrade: "websocket" }, signal: late.signal }).finally(() => { clearTimeout(limit) })
  const socket = response.webSocket
  if (!socket) {
    await response.body?.cancel()
    throw new Error(`speech service answered ${response.status}`)
  }
  socket.accept()
  return socket
}

export function toBase64(bytes: Uint8Array): string {
  let text = ""
  for (let start = 0; start < bytes.length; start += 8_192) text += String.fromCharCode(...bytes.subarray(start, start + 8_192))
  return btoa(text)
}

export function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0))
}
