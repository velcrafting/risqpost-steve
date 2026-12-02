/** Where the desk is, and Steve's own credential for it. Read at call time, never at import. */

export function deskUrl(): string {
  return process.env.DESK_URL ?? "http://127.0.0.1:8787";
}

export function deskToken(): string {
  const token = process.env.DESK_TOKEN;
  if (!token) throw new Error("DESK_TOKEN is not set.");
  return token;
}
