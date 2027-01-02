// Offline subset of #69. No gateway client, environment variables or live route.
const { timingSafeEqual } = require("node:crypto");
module.exports = async function receive(request, { secret, instance, allowed }, handle) {
  const expected = Buffer.from("Bearer " + secret);
  const actual = Buffer.from(request.headers.get("authorization") || "");
  if (
    !secret ||
    secret.length < 32 ||
    !instance ||
    !allowed?.size ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  )
    return 403;
  const event = await request.json().catch(() => null);
  if (!event) return 400;
  const data = event.data;
  const key = data?.key;
  const body = data?.message?.conversation ?? data?.message?.extendedTextMessage?.text;
  if (
    event.instance !== instance ||
    event.event !== "messages.upsert" ||
    key?.fromMe !== false ||
    typeof key.remoteJid !== "string" ||
    typeof key.id !== "string" ||
    !/^[\w-]{1,150}$/.test(key.id) ||
    typeof body !== "string" ||
    !body.trim() ||
    body.length > 4096
  )
    return 204;
  // Alternate address mapping remains unverified for this version. Reject ambiguity.
  if (key.remoteJidAlt !== undefined || key.participant != null) return 204;
  const phone = /^([1-9]\d{7,14})@s\.whatsapp\.net$/.exec(key.remoteJid)?.[1];
  if (!phone || !allowed.has(phone)) return 204;
  try {
    await handle({
      from: phone,
      id: ["evo", instance, phone, key.id].join(":"),
      type: "text",
      text: { body },
    });
    return 204;
  } catch {
    return 500;
  }
};
