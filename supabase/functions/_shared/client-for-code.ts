// The client behind a Field Portal code, and the limit on wrong codes (Trello #263, migration 2026-12-10_0215): 20 different wrong
// codes in one Eastern day from one connection, and every door of the portal stops answering that connection until the next day.
// 🛑 The address is cf-connecting-ip and nothing else: the caller can write anything first in x-forwarded-for, while Cloudflare refuses
// a request that brings its own cf-connecting-ip (both measured 2026-12-10).
// ip null = a signed-in staff person the caller has already checked: never counted, never stopped.
// deno-lint-ignore no-explicit-any
export async function clientForCode(db: any, code: string, ip: string | null): Promise<number | null | 'stopped'> {
  const { data, error } = await db.schema('customer').rpc('client_id_for_code', { p_code: code, p_ip: ip })
  if (error) throw new Error(`client_id_for_code: ${error.message}`)
  return data?.stopped === true ? 'stopped' : data?.client_id ?? null
}

export const visitorIp = (req: Request) => req.headers.get('cf-connecting-ip') ?? 'unknown'

export const STOPPED = { error: 'too_many_wrong_codes', detail: 'Too many wrong codes today. Call us at (305) 339-5638.' }