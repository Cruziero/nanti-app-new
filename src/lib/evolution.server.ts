import { timingSafeEqual } from "node:crypto";

export const privateBeta = () => process.env.WHATSAPP_PROVIDER === "evolution";

function allowed(phone: string) {
  return privateBeta() && process.env.VERCEL_ENV !== "production" &&
    /^[1-9]\d{7,14}$/.test(phone) &&
    process.env.EVOLUTION_TEST_NUMBERS?.split(",").map(n => n.trim()).includes(phone);
}

function instance() {
  const name = process.env.EVOLUTION_INSTANCE || "";
  return /^[\w-]{1,64}$/.test(name) ? name : "";
}

type TextMessage = { from: string; id: string; type: "text"; text: { body: string } };

export async function receiveBeta(request: Request, handle: (msg: TextMessage) => Promise<unknown>) {
  const secret = process.env.EVOLUTION_WEBHOOK_SECRET || "";
  const expected = Buffer.from("Bearer " + secret);
  const actual = Buffer.from(request.headers.get("authorization") || "");
  if (!privateBeta() || !instance() || secret.length < 32 ||
      actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return new Response(null, { status: 403 });
  }
  const event = await request.json().catch(() => null);
  if (!event) return new Response(null, { status: 400 });
  const data = event.data;
  const key = data?.key;
  const phone = /^([1-9]\d{7,14})@s\.whatsapp\.net$/.exec(key?.remoteJid)?.[1];
  const body = data?.message?.conversation ?? data?.message?.extendedTextMessage?.text;
  if (event.instance === instance() && event.event === "messages.upsert" &&
      key?.fromMe === false && phone && allowed(phone) &&
      typeof key.id === "string" && /^[\w-]{1,150}$/.test(key.id) &&
      typeof body === "string" && body.trim() && body.length <= 4096) {
    try {
      await handle({ from: phone, id: ["evo", instance(), phone, key.id].join(":"),
        type: "text", text: { body } });
    } catch {
      return new Response(null, { status: 500 });
    }
  }
  return new Response(null, { status: 204 });
}

export async function sendBetaText(to: string, text: string) {
  const number = to.replace(/^\+/, "");
  if (!allowed(number)) return false;
  const apikey = process.env.EVOLUTION_API_KEY;
  const base = new URL(process.env.EVOLUTION_API_URL || "");
  if (!instance() || !apikey || base.protocol !== "https:" || base.username || base.password)
    throw new Error("Invalid beta gateway configuration");
  const response = await fetch(base.origin + "/message/sendText/" + instance(), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { apikey, "Content-Type": "application/json" },
    body: JSON.stringify({ number, text }),
  });
  if (!response.ok) throw new Error("Beta send failed " + response.status);
  return true;
}
