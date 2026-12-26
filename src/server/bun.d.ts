import "bun";

// Bun 1.4.5 passes both arguments when a WebSocket callback throws.
// @types/bun 1.3.14 does not yet include this hook.
declare module "bun" {
  interface WebSocketHandler<T> {
    error?(error: unknown, ws: ServerWebSocket<T>): void;
  }
}
