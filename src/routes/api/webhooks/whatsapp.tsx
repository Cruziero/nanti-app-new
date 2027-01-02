import { createFileRoute } from "@tanstack/react-router";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { extractItems, type ExtractedItem } from "@/lib/nanti-ai.server";
import { loadLanguageLearningPrompt } from "@/lib/nanti-learning.functions";
import { loadEntityRoutinePrompt } from "@/lib/nanti-context-memory.functions";
import { detectExplicitLanguageTeaching, normalizedIntentText } from "@/lib/nanti-language";
import { parseSmartDate } from "@/lib/nanti-dates";
import { addDays, todayISO } from "@/lib/nanti-utils";

export const Route = createFileRoute("/api/webhooks/whatsapp")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const mode = url.searchParams.get("hub.mode");
        const token = url.searchParams.get("hub.verify_token");
        const challenge = url.searchParams.get("hub.challenge");

        if (
          (mode === "subscribe" || mode === "unsubscribe") &&
          challenge &&
          token &&
          token === process.env.WHATSAPP_VERIFY_TOKEN
        ) {
          return new Response(challenge, { status: 200 });
        }

        // Meta's dashboard does a plain reachability check before the real
        // handshake. A 403 there is rendered as "Forbidden" and reads as a
        // broken endpoint, so acknowledge liveness without echoing anything.
        // Verification itself still requires the token to match above.
        if (!mode && !token && !challenge) {
          return new Response("NANTI WhatsApp webhook endpoint.", { status: 200 });
        }

        return new Response("Forbidden", { status: 403 });
      },

      POST: async ({ request }) => {
        // Private transport is offline-only. Never fall through to Meta or the account DB.
        const provider = process.env["WHATSAPP_PROVIDER"];
        if (provider !== undefined && provider !== "meta") return new Response(null, { status: 403 });
        const rawBody = await request.text();
        const appSecret = process.env.WHATSAPP_APP_SECRET;
        if (!appSecret) {
          console.error("WhatsApp webhook rejected: WHATSAPP_APP_SECRET is missing");
          return new Response("Webhook not configured", { status: 503 });
        }
        if (!verifySignature(rawBody, request.headers.get("x-hub-signature-256"), appSecret)) {
          return new Response("Invalid signature", { status: 401 });
        }

        let body: WhatsAppWebhook;
        try {
          body = JSON.parse(rawBody) as WhatsAppWebhook;
        } catch {
          return new Response("Invalid JSON", { status: 400 });
        }

        if (body.object !== "whatsapp_business_account") {
          return new Response("OK", { status: 200 });
        }

        try {
          for (const entry of body.entry || []) {
            for (const change of entry.changes || []) {
              if (change.field !== "messages") continue;
              for (const status of change.value?.statuses || []) {
                await handleStatus(status);
              }
              for (const message of change.value?.messages || []) {
                await handleMessage(message);
              }
            }
          }
        } catch (error) {
          console.error("WhatsApp webhook processing failed:", error);
          // Return 500 so Meta can retry transient failures. Message IDs make processing idempotent.
          return new Response("Retry", { status: 500 });
        }

        return new Response("OK", { status: 200 });
      },
    },
  },
});

type IncomingMessage = {
  id: string;
  from: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  image?: { id?: string; caption?: string; mime_type?: string };
  document?: { id?: string; caption?: string; filename?: string; mime_type?: string };
};

type StatusUpdate = {
  id: string;
  status: "sent" | "delivered" | "read" | "failed";
  timestamp?: string;
  errors?: Array<{ title?: string; message?: string }>;
};

type WhatsAppWebhook = {
  object?: string;
  entry?: Array<{
    changes?: Array<{
      field?: string;
      value?: {
        messages?: IncomingMessage[];
        statuses?: StatusUpdate[];
      };
    }>;
  }>;
};

const DEFAULT_REMINDER_CHANNELS = ["in_app", "push"];

function adminClient() {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!url || !serviceKey) throw new Error("Supabase service credentials are missing");
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function verifySignature(rawBody: string, header: string | null, secret: string) {
  if (!header?.startsWith("sha256=")) return false;
  const receivedHex = header.slice("sha256=".length);
  if (!/^[a-f0-9]{64}$/i.test(receivedHex)) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const received = Buffer.from(receivedHex, "hex");
  return expected.length === received.length && timingSafeEqual(expected, received);
}

function normalizePhone(value: string) {
  const digits = value.replace(/\D/g, "");
  return digits ? `+${digits}` : "";
}

function messageContent(message: IncomingMessage) {
  if (message.type === "text") return message.text?.body?.trim() || "";
  if (message.type === "image") return message.image?.caption?.trim() || "[image]";
  if (message.type === "document") return message.document?.caption?.trim() || "[document]";
  return `[${message.type || "unknown"}]`;
}

function clarificationType(item: ExtractedItem) {
  const first = item.missingFields?.[0]?.toLowerCase();
  if (first?.includes("person") || first?.includes("who")) return "person";
  if (first?.includes("time") || first?.includes("jam")) return "time";
  if (first?.includes("date") || first?.includes("when") || first?.includes("tanggal")) return "date";
  return "confirmation";
}

function extractedDate(item: ExtractedItem, original: string) {
  if (item.kind === "waiting") return { date: null, time: null };
  if (item.whenParsed) return { date: item.whenParsed, time: item.dueTime || null };
  if (item.when) {
    const parsed = parseSmartDate(item.when);
    if (parsed.date || parsed.time) {
      return { date: parsed.date, time: item.dueTime || parsed.time };
    }
  }
  if (typeof item.dueOffsetDays === "number") {
    return { date: addDays(todayISO(), item.dueOffsetDays), time: item.dueTime || null };
  }
  const parsed = parseSmartDate(original);
  return { date: parsed.date, time: item.dueTime || parsed.time };
}

function reminderAt(
  date: string | null,
  time: string | null,
  offsetMinutes?: number | null,
) {
  if (!date) return null;
  const due = new Date(`${date}T${time || "09:00"}:00+07:00`);
  if (Number.isNaN(due.getTime())) return null;
  const fallback = time ? 60 : 0;
  const offset = offsetMinutes == null ? fallback : Math.max(0, offsetMinutes);
  return new Date(due.getTime() - offset * 60_000).toISOString();
}

function semanticContext(item: ExtractedItem, date: string | null, time: string | null) {
  return {
    normalizedText: item.normalizedText,
    what: item.what || item.action || item.title,
    who: item.who || item.person || "user",
    when: item.when || [date, time].filter(Boolean).join(" · ") || undefined,
    where: item.where || undefined,
    how: item.how || undefined,
    owner: item.who && item.who !== "user" ? "other" : "me",
    reminder: item.reminder
      ? {
          shouldRemind: Boolean(item.reminder.shouldRemind),
          strategy: item.reminder.strategy,
          offsetMinutes: item.reminder.offsetMinutes ?? null,
          reason: item.reminder.reason || undefined,
          message: item.reminder.message || undefined,
        }
      : undefined,
    typoCorrected:
      Boolean(item.normalizedText) &&
      Boolean(item.quote) &&
      item.normalizedText!.trim().toLowerCase() !== item.quote.trim().toLowerCase(),
    ambiguity: item.missingFields || [],
  };
}

async function reminderChannelsFor(
  supabase: ReturnType<typeof adminClient>,
  userId: string,
): Promise<string[]> {
  const { data, error } = await supabase
    .from("user_settings")
    .select("settings")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;

  const stored = (data?.settings as { reminderChannels?: unknown } | null)?.reminderChannels;
  if (Array.isArray(stored)) return stored as string[];

  const { data: link, error: linkError } = await supabase
    .from("whatsapp_user_links")
    .select("id")
    .eq("user_id", userId)
    .not("verified_at", "is", null)
    .maybeSingle();
  if (linkError) throw linkError;
  return link ? [...DEFAULT_REMINDER_CHANNELS, "whatsapp"] : DEFAULT_REMINDER_CHANNELS;
}

async function enableWhatsAppReminderChannel(
  supabase: ReturnType<typeof adminClient>,
  userId: string,
) {
  const { data, error } = await supabase
    .from("user_settings")
    .select("settings")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;

  const settings = (data?.settings as Record<string, unknown> | null) || {};
  const current = Array.isArray(settings.reminderChannels)
    ? (settings.reminderChannels as string[])
    : DEFAULT_REMINDER_CHANNELS;
  if (current.includes("whatsapp")) return;

  const { error: upsertError } = await supabase.from("user_settings").upsert({
    user_id: userId,
    settings: { ...settings, reminderChannels: [...current, "whatsapp"] },
    updated_at: new Date().toISOString(),
  });
  if (upsertError) throw upsertError;
}

async function handleMessage(
  message: IncomingMessage,
  client = adminClient,
  reply = sendText,
  extract = extractItems,
) {
  if (!message.id || !message.from) return;

  const supabase = client();
  const phone = normalizePhone(message.from);
  const content = messageContent(message);

  // Account linking deliberately works before a phone number is associated with a user.
  const linkMatch = /^\s*LINK\s+([A-Z0-9]{6,12})\s*$/i.exec(content);
  if (linkMatch) {
    const code = linkMatch[1]!.toUpperCase();
    const now = new Date().toISOString();
    const { data: link, error } = await supabase
      .from("whatsapp_user_links")
      .select("user_id,link_expires_at")
      .eq("link_code", code)
      .gt("link_expires_at", now)
      .maybeSingle();
    if (error) throw error;

    if (!link) {
      await reply(message.from, "Kode link NANTI tidak valid atau sudah kedaluwarsa. Buat kode baru dari Settings.");
      return;
    }

    const { data: phoneOwner, error: phoneOwnerError } = await supabase
      .from("whatsapp_user_links")
      .select("user_id")
      .eq("phone_number", phone)
      .not("verified_at", "is", null)
      .maybeSingle();
    if (phoneOwnerError) throw phoneOwnerError;
    if (phoneOwner && phoneOwner.user_id !== link.user_id) {
      await reply(
        message.from,
        "Nomor WhatsApp ini sudah terhubung ke akun NANTI lain. Putuskan koneksi lama dulu.",
      );
      return;
    }

    const { error: updateError } = await supabase
      .from("whatsapp_user_links")
      .update({
        phone_number: phone,
        verified_at: now,
        link_code: null,
        link_expires_at: null,
        updated_at: now,
      })
      .eq("user_id", link.user_id);
    if (updateError) throw updateError;

    await enableWhatsAppReminderChannel(supabase, link.user_id);

    const linkClaimed = await claimInboundMessage(supabase, link.user_id, message, content);
    if (linkClaimed) await updateMessageStatus(supabase, message.id, "processed");
    await supabase.from("product_events").insert({
      user_id: link.user_id,
      event_name: "whatsapp_connected",
      source: "whatsapp",
      properties: {},
    });
    await reply(
      message.from,
      "NANTI sudah terhubung. Mulai sekarang kirim atau forward hal penting ke sini. Saya akan bantu mengingatnya.",
    );
    return;
  }

  const { data: link, error: linkError } = await supabase
    .from("whatsapp_user_links")
    .select("user_id,pending_inbox_id")
    .eq("phone_number", phone)
    .not("verified_at", "is", null)
    .maybeSingle();
  if (linkError) throw linkError;
  if (!link) {
    // Do not retain unlinked conversation content.
    await reply(message.from, 'Nomor ini belum terhubung ke NANTI. Buka Settings → WhatsApp, lalu kirim "LINK KODE".');
    return;
  }

  const claimed = await claimInboundMessage(supabase, link.user_id, message, content);
  if (!claimed) return; // Already processed, or another delivery is actively processing it.

  try {
    const reminderChannels = await reminderChannelsFor(supabase, link.user_id);
    if (link.pending_inbox_id && message.type === "text" && content) {
      const resolved = await resolvePendingClarification(
        supabase,
        link.user_id,
        link.pending_inbox_id,
        content,
        reminderChannels,
      );
      if (resolved) {
        await clearPendingClarification(supabase, link.user_id);
        await updateMessageStatus(supabase, message.id, "processed");
        await reply(message.from, resolved);
        return;
      }
    }

    if (message.type !== "text" || !content) {
      await updateMessageStatus(supabase, message.id, "ignored");
      await reply(message.from, "Untuk sekarang, kirim atau forward teks ke NANTI. Dukungan gambar dan dokumen akan menyusul.");
      return;
    }

    const teaching = detectExplicitLanguageTeaching(content);
    if (teaching) {
      await recordLanguageMemoryAdmin(supabase, {
        userId: link.user_id,
        memoryType: teaching.memoryType,
        patternKey: `${teaching.memoryType}:${normalizedIntentText(teaching.pattern)}`,
        patternText: teaching.pattern,
        learnedValue: {
          meaning: teaching.meaning,
          ...(teaching.entityType ? { entityType: teaching.entityType } : {}),
          ...(teaching.offsetMinutes != null ? { offsetMinutes: teaching.offsetMinutes } : {}),
        },
        exampleText: content,
        confidence: 0.96,
      });

      if (teaching.memoryType === "entity_alias" && teaching.entityType) {
        if (teaching.entityType === "person") {
          const canonical = await resolvePersonAdmin(
            supabase,
            link.user_id,
            teaching.meaning,
            null,
          );
          if (canonical?.id) {
            await recordEntityAliasAdmin(supabase, {
              userId: link.user_id,
              entityType: "person",
              entityId: canonical.id,
              canonicalName: canonical.name,
              aliasText: teaching.pattern,
              confidence: 0.96,
              source: "whatsapp_explicit_teaching",
              metadata: { taught_from: content },
            });
          }
        } else if (teaching.entityType === "project") {
          const canonical = await resolveProjectAdmin(
            supabase,
            link.user_id,
            teaching.meaning,
          );
          if (canonical?.id) {
            await recordEntityAliasAdmin(supabase, {
              userId: link.user_id,
              entityType: "project",
              entityId: canonical.id,
              canonicalName: canonical.name,
              aliasText: teaching.pattern,
              confidence: 0.96,
              source: "whatsapp_explicit_teaching",
              metadata: { taught_from: content },
            });
          }
        } else {
          await recordEntityAliasAdmin(supabase, {
            userId: link.user_id,
            entityType: "location",
            canonicalName: teaching.meaning,
            aliasText: teaching.pattern,
            confidence: 0.96,
            source: "whatsapp_explicit_teaching",
            metadata: { taught_from: content },
          });
        }
      }

      await updateMessageStatus(supabase, message.id, "processed");
      await reply(
        message.from,
        `Siap. Saya ingat “${teaching.pattern}” sebagai “${teaching.meaning}”.`,
      );
      return;
    }

    const { data: conversation, error: conversationError } = await supabase
      .from("conversations")
      .upsert(
        {
          user_id: link.user_id,
          source: "WhatsApp",
          participant: phone,
          message_text: content.slice(0, 20000),
          source_external_id: message.id,
        },
        { onConflict: "user_id,source_external_id" },
      )
      .select("id")
      .single();
    if (conversationError) throw conversationError;

    const [learning, entityRoutineMemory] = await Promise.all([
      loadLanguageLearningPrompt(supabase, link.user_id),
      loadEntityRoutinePrompt(supabase, link.user_id),
    ]);
    const extraction = await extract(
      content,
      "WhatsApp",
      [learning, entityRoutineMemory].filter(Boolean).join("\n\n"),
    );
    const created = [];
    let clarification: { id: string; question: string } | null = null;

    for (let index = 0; index < extraction.items.length; index++) {
      const item = extraction.items[index]!;
      const result = await persistExtractedItem(
        supabase,
        link.user_id,
        conversation.id,
        item,
        content,
        `${message.id}:${index}`,
        reminderChannels,
      );
      created.push(result);
      if (result.entity === "inbox" && !clarification) {
        clarification = {
          id: result.id,
          question: result.question || "Mau NANTI simpan ini sebagai tugas?",
        };
      }
    }

    if (clarification) {
      await supabase
        .from("whatsapp_user_links")
        .update({ pending_inbox_id: clarification.id, updated_at: new Date().toISOString() })
        .eq("user_id", link.user_id);
    }

    await supabase.from("product_events").insert({
      user_id: link.user_id,
      event_name: "whatsapp_capture_processed",
      source: "whatsapp",
      properties: {
        detected_count: extraction.items.length,
        saved_count: created.length,
        needs_clarification: Boolean(clarification),
      },
    });
    await updateMessageStatus(supabase, message.id, "processed");

    if (!created.length) {
      await reply(message.from, "Saya belum melihat hal yang perlu dijadikan tugas dari pesan itu.");
      return;
    }
    if (clarification) {
      await reply(message.from, `Saya menangkap sesuatu yang penting. ${clarification.question}`);
      return;
    }

    const first = created[0];
    const suffix = created.length > 1 ? ` (+${created.length - 1} lainnya)` : "";
    await reply(
      message.from,
      `✓ Tersimpan: ${first?.title || "hal penting"}${suffix}. Saya akan mengingatnya untukmu.`,
    );
  } catch (error) {
    await updateMessageStatus(
      supabase,
      message.id,
      "failed",
      error instanceof Error ? error.message.slice(0, 500) : "Processing failed",
    );
    throw error;
  }
}

async function claimInboundMessage(
  supabase: ReturnType<typeof adminClient>,
  userId: string,
  message: IncomingMessage,
  content: string,
) {
  const { data: existing, error: existingError } = await supabase
    .from("whatsapp_messages")
    .select("id,user_id,status,updated_at")
    .eq("external_message_id", message.id)
    .maybeSingle();
  if (existingError) throw existingError;

  if (existing) {
    if (existing.user_id !== userId) {
      throw new Error("WhatsApp message ID is already associated with another user.");
    }
    if (existing.status === "processed" || existing.status === "ignored") return false;
    if (existing.status === "processing") {
      const updatedAt = new Date(existing.updated_at || 0).getTime();
      if (Date.now() - updatedAt < 5 * 60_000) return false;
    }

    const { data: claimed, error } = await supabase
      .from("whatsapp_messages")
      .update({
        status: "processing",
        error: null,
        content: content.slice(0, 20000),
        raw_payload: message,
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id)
      .eq("user_id", userId)
      .eq("status", existing.status)
      .eq("updated_at", existing.updated_at)
      .select("id")
      .maybeSingle();
    if (error) throw error;
    return Boolean(claimed);
  }

  const { error } = await supabase.from("whatsapp_messages").insert({
    user_id: userId,
    external_message_id: message.id,
    direction: "inbound",
    message_type: ["text", "image", "document"].includes(message.type || "")
      ? message.type
      : "unknown",
    content: content.slice(0, 20000),
    from_number: normalizePhone(message.from),
    status: "processing",
    raw_payload: message,
    updated_at: new Date().toISOString(),
  });
  // Two first deliveries can both observe no row. Only acknowledge a verified duplicate.
  if (error?.code === "23505") {
    const { data: winner, error: lookupError } = await supabase
      .from("whatsapp_messages")
      .select("user_id,status")
      .eq("external_message_id", message.id)
      .maybeSingle();
    if (lookupError) throw lookupError;
    if (winner?.user_id === userId && ["processing", "processed", "ignored"].includes(winner.status)) {
      return false;
    }
  }
  if (error) throw error;
  return true;
}

async function updateMessageStatus(
  supabase: ReturnType<typeof adminClient>,
  messageId: string,
  status: "processed" | "ignored" | "failed",
  error?: string,
) {
  const { error: updateError } = await supabase
    .from("whatsapp_messages")
    .update({ status, error: error || null, updated_at: new Date().toISOString() })
    .eq("external_message_id", messageId);
  if (updateError) throw updateError;
}

async function persistExtractedItem(
  supabase: ReturnType<typeof adminClient>,
  userId: string,
  conversationId: string,
  item: ExtractedItem,
  original: string,
  sourceExternalId: string,
  reminderChannels: string[],
): Promise<{ entity: "task" | "waiting" | "inbox"; id: string; title: string; question?: string }> {
  const { date, time } = extractedDate(item, original);
  const semantics = semanticContext(item, date, time);
  const needsClarification = Boolean(item.needsClarification) || item.confidence < 0.72;

  if (needsClarification) {
    const type = clarificationType(item);
    const question =
      item.clarifyingQuestion ||
      (item.kind === "waiting"
        ? "Kamu sedang menunggu siapa?"
        : "Mau NANTI simpan ini sebagai tugas?");
    const { data, error } = await supabase
      .from("inbox_items")
      .upsert({
        user_id: userId,
        source_external_id: sourceExternalId,
        type: item.kind,
        title: item.title,
        person_name: item.person,
        project_name: item.project,
        due_date: date,
        conversation_text: original.slice(0, 5000),
        source: "WhatsApp",
        source_type: "whatsapp",
        clarification_type: type,
        clarification_question: question,
        semantic_context: semantics,
        status: "pending",
      }, { onConflict: "user_id,source_external_id" })
      .select("*")
      .single();
    if (error) throw error;
    return { entity: "inbox", id: data.id, title: data.title, question };
  }

  const person = item.person
    ? await resolvePersonAdmin(supabase, userId, item.person, item.org)
    : null;
  const project = item.project
    ? await resolveProjectAdmin(supabase, userId, item.project)
    : null;

  if (item.kind === "waiting") {
    const { data, error } = await supabase
      .from("waiting_items")
      .upsert({
        user_id: userId,
        source_external_id: sourceExternalId,
        title: item.title,
        person_id: person?.id || null,
        project_id: project?.id || null,
        person_name: item.person,
        project_name: item.project,
        status: "waiting",
        started_at: new Date().toISOString(),
        follow_up_at: new Date(Date.now() + 2 * 86400000).toISOString(),
        auto_follow_up_enabled: true,
        source: "WhatsApp",
        source_type: "whatsapp",
        quote: item.quote || original.slice(0, 2000),
        ai_note: item.aiNote || "",
        confidence: item.confidence,
        conversation_id: conversationId,
        semantic_context: semantics,
      }, { onConflict: "user_id,source_external_id" })
      .select("id,title")
      .single();
    if (error) throw error;
    if (person?.id) {
      await recordPersonActivityAdmin(supabase, {
        userId,
        personId: person.id,
        eventType: "captured",
        itemId: data.id,
        conversationId,
        summary: `Captured from WhatsApp: ${data.title}`,
        source: "WhatsApp",
        dedupeKey: `whatsapp:${sourceExternalId}:activity`,
        metadata: { kind: "waiting" },
      });
    }
    return { entity: "waiting", id: data.id, title: data.title };
  }

  const enableReminder =
    Boolean(date) ||
    Boolean(item.reminderRequired) ||
    Boolean(item.reminder?.shouldRemind);
  const { data, error } = await supabase
    .from("tasks")
    .upsert({
      user_id: userId,
      source_external_id: sourceExternalId,
      title: item.title,
      person_id: person?.id || null,
      project_id: project?.id || null,
      type: item.kind,
      status: "pending",
      priority: item.priority || "medium",
      due_date: date,
      time,
      person_name: item.person,
      project_name: item.project,
      source: "WhatsApp",
      source_type: "whatsapp",
      quote: item.quote || original.slice(0, 2000),
      ai_note: item.aiNote || "",
      confidence: item.confidence,
      conversation_id: conversationId,
      reminder_enabled: enableReminder,
      reminder_time: enableReminder
        ? reminderAt(date, time, item.reminder?.offsetMinutes)
        : null,
      reminder_channels: enableReminder ? reminderChannels : [],
      reminder_intensity: "normal",
      semantic_context: semantics,
    }, { onConflict: "user_id,source_external_id" })
    .select("*")
    .single();
  if (error) throw error;
  if (person?.id) {
    await recordPersonActivityAdmin(supabase, {
      userId,
      personId: person.id,
      eventType: "captured",
      itemId: data.id,
      conversationId,
      summary: `Captured from WhatsApp: ${data.title}`,
      source: "WhatsApp",
      dedupeKey: `whatsapp:${sourceExternalId}:activity`,
      metadata: { kind: item.kind },
    });
  }
  await observeRoutineAdmin(supabase, userId, {
    sourceItemId: data.id,
    what: semantics.what || item.title,
    where: semantics.where,
    how: semantics.how,
    time,
    person: person?.name || item.person || null,
    project: project?.name || item.project || null,
    reminderOffsetMinutes: item.reminder?.offsetMinutes ?? null,
    exampleText: item.quote || original,
    explicitRecurrence: /\b(setiap|tiap|biasanya|rutin|selalu|every|usually|weekly|daily|harian|mingguan)\b/i.test(
      [item.quote, item.normalizedText, original].filter(Boolean).join(" "),
    ),
  });
  return { entity: "task", id: data.id, title: data.title };
}

async function resolvePendingClarification(
  supabase: ReturnType<typeof adminClient>,
  userId: string,
  inboxId: string,
  answer: string,
  reminderChannels: string[],
) {
  const { data: inbox, error } = await supabase
    .from("inbox_items")
    .select("*")
    .eq("id", inboxId)
    .eq("user_id", userId)
    .eq("status", "pending")
    .maybeSingle();
  if (error) throw error;
  if (!inbox) return null;

  const lower = answer.trim().toLowerCase();
  if (
    inbox.clarification_type === "confirmation" &&
    /^(tidak|nggak|ga|gak|no|bukan)\b/.test(lower)
  ) {
    const { error: ignoreError } = await supabase
      .from("inbox_items")
      .update({ status: "ignored", updated_at: new Date().toISOString() })
      .eq("id", inbox.id)
      .eq("user_id", userId);
    if (ignoreError) throw ignoreError;
    return "Oke, saya abaikan. Itu tidak akan jadi tugas.";
  }

  if (
    inbox.clarification_type === "confirmation" &&
    !/^(ya|iya|yes|y|betul|benar|simpan|save)\b/.test(lower)
  ) {
    return 'Cukup jawab "ya" atau "tidak" untuk yang ini.';
  }

  const details: { personName?: string; due?: string; time?: string } = {};
  if (inbox.clarification_type === "person") {
    details.personName = answer.trim().slice(0, 200);
  }
  if (inbox.clarification_type === "date" || inbox.clarification_type === "time") {
    const parsed = parseSmartDate(answer);
    if (!parsed.date && !parsed.time) {
      return 'Saya belum menangkap waktunya. Contoh: "besok jam 10 pagi".';
    }
    details.due = parsed.date || undefined;
    details.time = parsed.time || undefined;
  }

  const promoted = await promoteInboxAdmin(supabase, userId, inbox, details, reminderChannels);
  if (inbox.clarification_type === "person" || inbox.clarification_type === "date" || inbox.clarification_type === "time") {
    await recordLanguageMemoryAdmin(supabase, {
      userId,
      memoryType: "correction_example",
      patternKey: `whatsapp-clarify:${inbox.clarification_type}:${normalizedIntentText(
        String(inbox.conversation_text || inbox.title || ""),
      ).slice(0, 360)}`,
      patternText: String(inbox.conversation_text || inbox.title || "WhatsApp clarification"),
      learnedValue: {
        field: inbox.clarification_type,
        answer,
        details,
      },
      exampleText: answer,
      sourceItemId: promoted.id,
      confidence: 0.84,
    });
  }
  return promoted.kind === "waiting"
    ? `Siap. Saya catat kamu menunggu ${details.personName || inbox.person_name || "orang itu"}.`
    : `Siap. “${promoted.title}” sudah saya simpan.`;
}

async function promoteInboxAdmin(
  supabase: ReturnType<typeof adminClient>,
  userId: string,
  inbox: Record<string, any>,
  details: { personName?: string; due?: string; time?: string },
  reminderChannels: string[],
) {
  const personName = details.personName || inbox.person_name;
  const person = personName
    ? await resolvePersonAdmin(supabase, userId, personName, null)
    : null;
  const project = inbox.project_name
    ? await resolveProjectAdmin(supabase, userId, String(inbox.project_name))
    : null;

  if (inbox.type === "waiting") {
    const { data, error } = await supabase
      .from("waiting_items")
      .insert({
        user_id: userId,
        title: inbox.title,
        person_id: person?.id || null,
        project_id: project?.id || null,
        person_name: personName,
        project_name: inbox.project_name,
        status: "waiting",
        started_at: new Date().toISOString(),
        follow_up_at: new Date(Date.now() + 2 * 86400000).toISOString(),
        auto_follow_up_enabled: true,
        source: inbox.source || "WhatsApp",
        source_type: "whatsapp",
        quote: inbox.conversation_text || "",
        confidence: 0.8,
        semantic_context: inbox.semantic_context || {},
      })
      .select("id,title")
      .single();
    if (error) throw error;
    const { error: updateError } = await supabase
      .from("inbox_items")
      .update({ status: "tracked", updated_at: new Date().toISOString() })
      .eq("id", inbox.id)
      .eq("user_id", userId);
    if (updateError) throw updateError;
    if (person?.id) {
      await recordPersonActivityAdmin(supabase, {
        userId,
        personId: person.id,
        eventType: "captured",
        itemId: data.id,
        summary: `Clarified from WhatsApp: ${data.title}`,
        source: "WhatsApp",
        dedupeKey: `whatsapp:promoted:${inbox.id}`,
        metadata: { kind: "waiting" },
      });
    }
    return { ...data, kind: "waiting" };
  }

  const due = details.due || (inbox.due_date ? String(inbox.due_date).slice(0, 10) : null);
  const { data, error } = await supabase
    .from("tasks")
    .insert({
      user_id: userId,
      title: inbox.title,
      person_id: person?.id || null,
      project_id: project?.id || null,
      type: inbox.type,
      status: "pending",
      priority: "medium",
      due_date: due,
      time: details.time || null,
      person_name: personName,
      project_name: inbox.project_name,
      source: inbox.source || "WhatsApp",
      source_type: "whatsapp",
      quote: inbox.conversation_text || "",
      confidence: 0.8,
      semantic_context: inbox.semantic_context || {},
      reminder_enabled: Boolean(due || details.time),
      reminder_time: due
        ? reminderAt(
            due,
            details.time || null,
            Number(inbox.semantic_context?.reminder?.offsetMinutes ?? (details.time ? 60 : 0)),
          )
        : null,
      reminder_channels: due || details.time ? reminderChannels : [],
      reminder_intensity: "normal",
    })
    .select("id,title")
    .single();
  if (error) throw error;

  const { error: updateError } = await supabase
    .from("inbox_items")
    .update({ status: "tracked", task_id: data.id, updated_at: new Date().toISOString() })
    .eq("id", inbox.id)
    .eq("user_id", userId);
  if (updateError) throw updateError;
  if (person?.id) {
    await recordPersonActivityAdmin(supabase, {
      userId,
      personId: person.id,
      eventType: "captured",
      itemId: data.id,
      summary: `Clarified from WhatsApp: ${data.title}`,
      source: "WhatsApp",
      dedupeKey: `whatsapp:promoted:${inbox.id}`,
      metadata: { kind: inbox.type },
    });
  }
  return { ...data, kind: inbox.type };
}

async function recordEntityAliasAdmin(
  supabase: ReturnType<typeof adminClient>,
  input: {
    userId: string;
    entityType: "person" | "project" | "location";
    entityId?: string | null;
    canonicalName: string;
    aliasText: string;
    confidence?: number;
    source?: string;
    metadata?: Record<string, unknown>;
  },
) {
  const aliasKey = input.aliasText.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 500);
  if (!aliasKey) return;

  const payload = {
    user_id: input.userId,
    entity_type: input.entityType,
    person_id: input.entityType === "person" ? input.entityId || null : null,
    project_id: input.entityType === "project" ? input.entityId || null : null,
    canonical_name: input.canonicalName.trim().slice(0, 500),
    alias_text: input.aliasText.trim().slice(0, 1000),
    alias_key: aliasKey,
    metadata: input.metadata || {},
    confidence: Math.max(0, Math.min(1, input.confidence ?? 0.78)),
    evidence_count: 1,
    active: true,
    source: input.source || null,
    last_seen_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const { data: existing, error: existingError } = await supabase
    .from("entity_aliases")
    .select("id,evidence_count,confidence,canonical_name")
    .eq("user_id", input.userId)
    .eq("entity_type", input.entityType)
    .eq("alias_key", aliasKey)
    .maybeSingle();
  if (existingError) throw existingError;

  if (existing) {
    const sameCanonical =
      String(existing.canonical_name || "").toLowerCase() ===
      input.canonicalName.trim().toLowerCase();
    const { error } = await supabase
      .from("entity_aliases")
      .update({
        ...payload,
        evidence_count: Number(existing.evidence_count || 1) + 1,
        confidence: Math.min(
          0.99,
          Math.max(Number(existing.confidence || 0), payload.confidence) +
            (sameCanonical ? 0.04 : 0.01),
        ),
      })
      .eq("id", existing.id)
      .eq("user_id", input.userId);
    if (error) throw error;
    return;
  }

  const { error } = await supabase.from("entity_aliases").insert(payload);
  if (error) throw error;
}

function stripPersonHonorific(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/^(pak|bapak|bu|ibu|mas|mbak)\s+/, "");
}

function stripProjectPrefix(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/^(project|proyek)\s+/, "");
}

async function resolvePersonAdmin(
  supabase: ReturnType<typeof adminClient>,
  userId: string,
  name: string,
  company?: string | null,
) {
  const cleanName = name.trim().slice(0, 200);
  if (!cleanName) return null;
  const aliasKey = cleanName.toLowerCase().replace(/\s+/g, " ");

  const { data: alias, error: aliasError } = await supabase
    .from("entity_aliases")
    .select("person_id")
    .eq("user_id", userId)
    .eq("entity_type", "person")
    .eq("active", true)
    .eq("alias_key", aliasKey)
    .order("confidence", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (aliasError) throw aliasError;

  let existing: any = null;
  if (alias?.person_id) {
    const { data, error } = await supabase
      .from("people")
      .select("*")
      .eq("id", alias.person_id)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw error;
    existing = data;
  }

  if (!existing) {
    const { data, error } = await supabase
      .from("people")
      .select("*")
      .eq("user_id", userId)
      .ilike("name", cleanName)
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    existing = data;
  }

  if (!existing) {
    const { data: candidates, error } = await supabase
      .from("people")
      .select("*")
      .eq("user_id", userId)
      .limit(100);
    if (error) throw error;
    const stripped = stripPersonHonorific(cleanName);
    if (stripped.length >= 3) {
      existing = (candidates || []).find(
        (candidate: any) => stripPersonHonorific(String(candidate.name || "")) === stripped,
      ) || null;
    }
  }

  if (existing) {
    if (aliasKey !== String(existing.name || "").trim().toLowerCase().replace(/\s+/g, " ")) {
      await recordEntityAliasAdmin(supabase, {
        userId,
        entityType: "person",
        entityId: existing.id,
        canonicalName: existing.name,
        aliasText: cleanName,
        confidence: 0.82,
        source: "whatsapp_resolver",
        metadata: { auto: true },
      });
    }
    if (company && !existing.company) {
      const { data: updated, error } = await supabase
        .from("people")
        .update({ company: company.trim().slice(0, 200), updated_at: new Date().toISOString() })
        .eq("id", existing.id)
        .eq("user_id", userId)
        .select("*")
        .single();
      if (error) throw error;
      return updated;
    }
    return existing;
  }

  const { data, error } = await supabase
    .from("people")
    .insert({
      user_id: userId,
      name: cleanName,
      company: company?.trim().slice(0, 200) || null,
      last_conversation_at: new Date().toISOString(),
    })
    .select("*")
    .single();
  if (!error) return data;
  if ((error as { code?: string }).code !== "23505") throw error;

  const { data: raced, error: racedError } = await supabase
    .from("people")
    .select("*")
    .eq("user_id", userId)
    .ilike("name", cleanName)
    .limit(1)
    .single();
  if (racedError) throw racedError;
  return raced;
}

async function resolveProjectAdmin(
  supabase: ReturnType<typeof adminClient>,
  userId: string,
  name: string,
) {
  const cleanName = name.trim().slice(0, 200);
  if (!cleanName) return null;
  const aliasKey = cleanName.toLowerCase().replace(/\s+/g, " ");

  const { data: alias, error: aliasError } = await supabase
    .from("entity_aliases")
    .select("project_id")
    .eq("user_id", userId)
    .eq("entity_type", "project")
    .eq("active", true)
    .eq("alias_key", aliasKey)
    .order("confidence", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (aliasError) throw aliasError;

  let existing: any = null;
  if (alias?.project_id) {
    const { data, error } = await supabase
      .from("projects")
      .select("*")
      .eq("id", alias.project_id)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw error;
    existing = data;
  }

  if (!existing) {
    const { data, error } = await supabase
      .from("projects")
      .select("*")
      .eq("user_id", userId)
      .ilike("name", cleanName)
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    existing = data;
  }

  if (!existing) {
    const { data: candidates, error } = await supabase
      .from("projects")
      .select("*")
      .eq("user_id", userId)
      .limit(100);
    if (error) throw error;
    const stripped = stripProjectPrefix(cleanName);
    if (stripped.length >= 2) {
      existing = (candidates || []).find(
        (candidate: any) => stripProjectPrefix(String(candidate.name || "")) === stripped,
      ) || null;
    }
  }

  if (existing) {
    if (aliasKey !== String(existing.name || "").trim().toLowerCase().replace(/\s+/g, " ")) {
      await recordEntityAliasAdmin(supabase, {
        userId,
        entityType: "project",
        entityId: existing.id,
        canonicalName: existing.name,
        aliasText: cleanName,
        confidence: 0.82,
        source: "whatsapp_resolver",
        metadata: { auto: true },
      });
    }
    return existing;
  }

  const { data, error } = await supabase
    .from("projects")
    .insert({ user_id: userId, name: cleanName, description: "" })
    .select("*")
    .single();
  if (!error) return data;
  if ((error as { code?: string }).code !== "23505") throw error;

  const { data: raced, error: racedError } = await supabase
    .from("projects")
    .select("*")
    .eq("user_id", userId)
    .ilike("name", cleanName)
    .limit(1)
    .single();
  if (racedError) throw racedError;
  return raced;
}

async function observeRoutineAdmin(
  supabase: ReturnType<typeof adminClient>,
  userId: string,
  input: {
    sourceItemId: string;
    what: string;
    where?: string | null;
    how?: string | null;
    time?: string | null;
    person?: string | null;
    project?: string | null;
    reminderOffsetMinutes?: number | null;
    exampleText?: string | null;
    explicitRecurrence?: boolean;
  },
) {
  const key = [
    "action",
    normalizedIntentText(input.what).slice(0, 260),
    input.where ? `where:${normalizedIntentText(input.where).slice(0, 160)}` : "",
    input.time ? `time:${input.time}` : "",
    input.person ? `person:${normalizedIntentText(input.person).slice(0, 120)}` : "",
    input.project ? `project:${normalizedIntentText(input.project).slice(0, 120)}` : "",
  ].filter(Boolean).join("|");

  const learnedValue = {
    what: input.what,
    ...(input.where ? { where: input.where } : {}),
    ...(input.how ? { how: input.how } : {}),
    ...(input.time ? { time: input.time } : {}),
    ...(input.person ? { person: input.person } : {}),
    ...(input.project ? { project: input.project } : {}),
    ...(input.reminderOffsetMinutes != null
      ? { reminderOffsetMinutes: input.reminderOffsetMinutes }
      : {}),
  };

  const { data: existing, error: existingError } = await supabase
    .from("user_routines")
    .select("id,evidence_count,confidence,learned_value")
    .eq("user_id", userId)
    .eq("routine_key", key)
    .maybeSingle();
  if (existingError) throw existingError;

  const startingConfidence = input.explicitRecurrence ? 0.9 : 0.55;
  if (existing) {
    const sameValue =
      JSON.stringify(existing.learned_value || {}) === JSON.stringify(learnedValue);
    const { error } = await supabase
      .from("user_routines")
      .update({
        title: input.what.slice(0, 500),
        learned_value: learnedValue,
        example_text: input.exampleText?.slice(0, 3000) || null,
        source_item_id: input.sourceItemId,
        evidence_count: Number(existing.evidence_count || 1) + 1,
        confidence: Math.min(
          0.97,
          Math.max(Number(existing.confidence || 0), startingConfidence) +
            (sameValue ? 0.06 : 0.02),
        ),
        active: true,
        last_observed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id)
      .eq("user_id", userId);
    if (error) throw error;
  } else {
    const { error } = await supabase.from("user_routines").insert({
      user_id: userId,
      routine_type: "action",
      routine_key: key,
      title: input.what.slice(0, 500),
      learned_value: learnedValue,
      example_text: input.exampleText?.slice(0, 3000) || null,
      source_item_id: input.sourceItemId,
      confidence: startingConfidence,
      evidence_count: 1,
      active: true,
      last_observed_at: new Date().toISOString(),
    });
    if (error) throw error;
  }

  if (input.where) {
    await recordEntityAliasAdmin(supabase, {
      userId,
      entityType: "location",
      canonicalName: input.where,
      aliasText: input.where,
      confidence: input.explicitRecurrence ? 0.88 : 0.62,
      source: "routine_observation",
      metadata: { observed_from_routine: true },
    });
  }
}

async function recordPersonActivityAdmin(
  supabase: ReturnType<typeof adminClient>,
  input: {
    userId: string;
    personId: string;
    eventType: "captured" | "completed" | "followed_up" | "received" | "conversation" | "note";
    itemId?: string | null;
    conversationId?: string | null;
    summary: string;
    source?: string | null;
    dedupeKey?: string | null;
    metadata?: Record<string, unknown>;
  },
) {
  const occurredAt = new Date().toISOString();
  const { error } = await supabase.from("person_activity").insert({
    user_id: input.userId,
    person_id: input.personId,
    event_type: input.eventType,
    item_id: input.itemId ?? null,
    conversation_id: input.conversationId ?? null,
    summary: input.summary.slice(0, 1000),
    source: input.source ?? null,
    occurred_at: occurredAt,
    dedupe_key: input.dedupeKey ?? null,
    metadata: input.metadata ?? {},
  });
  if (error && (error as { code?: string }).code !== "23505") throw error;

  const { error: personError } = await supabase
    .from("people")
    .update({ last_conversation_at: occurredAt, updated_at: occurredAt })
    .eq("id", input.personId)
    .eq("user_id", input.userId);
  if (personError) throw personError;
}

async function recordLanguageMemoryAdmin(
  supabase: ReturnType<typeof adminClient>,
  input: {
    userId: string;
    memoryType:
      | "phrase_alias"
      | "entity_alias"
      | "reminder_preference"
      | "correction_example"
      | "style_preference";
    patternKey: string;
    patternText: string;
    learnedValue: Record<string, unknown>;
    exampleText?: string | null;
    sourceItemId?: string | null;
    confidence?: number;
  },
) {
  const key = input.patternKey.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 500);
  const { data: existing, error: existingError } = await supabase
    .from("user_language_memory")
    .select("id,evidence_count,confidence,learned_value")
    .eq("user_id", input.userId)
    .eq("memory_type", input.memoryType)
    .eq("pattern_key", key)
    .maybeSingle();
  if (existingError) throw existingError;

  if (existing) {
    const sameValue =
      JSON.stringify(existing.learned_value || {}) === JSON.stringify(input.learnedValue || {});
    const { error } = await supabase
      .from("user_language_memory")
      .update({
        pattern_text: input.patternText.slice(0, 1000),
        learned_value: input.learnedValue,
        example_text: input.exampleText?.slice(0, 3000) || null,
        source_item_id: input.sourceItemId || null,
        evidence_count: Number(existing.evidence_count || 1) + 1,
        confidence: Math.min(
          0.98,
          Math.max(Number(existing.confidence || 0), input.confidence ?? 0.72)
            + (sameValue ? 0.04 : 0.01),
        ),
        active: true,
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id)
      .eq("user_id", input.userId);
    if (error) throw error;
    return;
  }

  const { error } = await supabase.from("user_language_memory").insert({
    user_id: input.userId,
    memory_type: input.memoryType,
    pattern_key: key,
    pattern_text: input.patternText.slice(0, 1000),
    learned_value: input.learnedValue,
    example_text: input.exampleText?.slice(0, 3000) || null,
    source_item_id: input.sourceItemId || null,
    confidence: Math.max(0, Math.min(1, input.confidence ?? 0.72)),
    evidence_count: 1,
    active: true,
  });
  if (error) throw error;
}

async function clearPendingClarification(
  supabase: ReturnType<typeof adminClient>,
  userId: string,
) {
  const { error } = await supabase
    .from("whatsapp_user_links")
    .update({ pending_inbox_id: null, updated_at: new Date().toISOString() })
    .eq("user_id", userId);
  if (error) throw error;
}

async function handleStatus(status: StatusUpdate) {
  if (!status.id) return;
  const supabase = adminClient();
  const errorText = status.errors?.map((error) => error.message || error.title).filter(Boolean).join("; ");
  const { error } = await supabase
    .from("whatsapp_messages")
    .update({
      status: status.status,
      error: errorText || null,
      updated_at: status.timestamp
        ? new Date(Number(status.timestamp) * 1000).toISOString()
        : new Date().toISOString(),
    })
    .eq("external_message_id", status.id);
  if (error) throw error;
}

async function sendText(to: string, text: string) {
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const version = process.env.WHATSAPP_GRAPH_VERSION || "v26.0";
  if (!phoneNumberId || !accessToken) return false;

  const response = await fetch(
    `https://graph.facebook.com/${version}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: to.replace(/\D/g, ""),
        type: "text",
        text: { body: text.slice(0, 4096), preview_url: false },
      }),
    },
  );
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    console.error("WhatsApp send failed", response.status, detail.slice(0, 300));
    return false;
  }
  return true;
}
