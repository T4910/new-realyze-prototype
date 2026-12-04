export const utcDay = (ts: number) => new Date(ts).toISOString().slice(0, 10)
export const startOfUtcMonth = (ts: number) => {
  const d = new Date(ts)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
}
