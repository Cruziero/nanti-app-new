import type { SupabaseClient } from "@supabase/supabase-js";

const SITE_URL = process.env.VITE_SITE_URL || "https://nanti.site";

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Sends one reminder email through Resend. Returns 1 when accepted, 0 otherwise. */
export async function sendEmailNotification(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any, any, any>,
  userId: string,
  message: { subject: string; body: string; path: string },
) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return 0;

  const { data, error } = await supabase.auth.admin.getUserById(userId);
  if (error) {
    console.error("Email reminder: could not load user", error.message);
    return 0;
  }
  const to = data.user?.email;
  if (!to || !data.user?.email_confirmed_at) return 0;

  const from = process.env.REMINDER_EMAIL_FROM || "NANTI <pengingat@nanti.site>";
  const link = `${SITE_URL}${message.path}`;
  const settingsLink = `${SITE_URL}/app/settings`;
  const text = `${message.body}\n\nBuka NANTI: ${link}\n\nMatikan email pengingat di ${settingsLink}`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#1a1a1a;background:#fafaf9">
<div style="max-width:480px;margin:0 auto">
<p style="font-size:15px;line-height:1.5;margin:0 0 20px">${escapeHtml(message.body)}</p>
<p style="margin:0 0 28px"><a href="${link}" style="display:inline-block;padding:10px 18px;background:#1a1a1a;color:#fff;text-decoration:none;border-radius:8px;font-size:14px">Buka NANTI</a></p>
<p style="font-size:12px;color:#78716c;margin:0">Matikan email pengingat di <a href="${settingsLink}" style="color:#78716c">Pengaturan</a>.</p>
</div></body></html>`;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject: message.subject.slice(0, 200),
      text,
      html,
      headers: { "List-Unsubscribe": `<${settingsLink}>` },
    }),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    console.error("Email reminder failed", response.status, detail.slice(0, 300));
    return 0;
  }
  return 1;
}
