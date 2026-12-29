# Private Evolution test

Use a separate preview with a test Supabase project, test accounts and no production credentials. Keep WHATSAPP_PROVIDER unset for Meta. Never set it to evolution in production. Preview access controls must permit the authenticated webhook.

Set these server variables only in the isolated preview.

    WHATSAPP_PROVIDER=evolution
    EVOLUTION_API_URL=https://your-private-gateway.example
    EVOLUTION_INSTANCE=nanti-beta
    EVOLUTION_API_KEY=<instance key>
    EVOLUTION_WEBHOOK_SECRET=<random 32+ character secret separate from API key>
    EVOLUTION_TEST_NUMBERS=628123456789

Replace the example with consenting testers' international digits separated by commas. Use a dedicated test number for the bot. Deploy and activate Evolution v2 on a persistent host with HTTPS, restricted manager access and persistent database. Pair the Baileys instance using Linked Devices. Configure MESSAGES_UPSERT only, by-event URL off, base64 off, pointing to the preview /api/webhooks/whatsapp with custom Authorization header containing Bearer followed by a space and the webhook secret. Never log webhook bodies.

Run node --experimental-strip-types tests/evolution-private.mjs with Node 22.6+ for simulated checks. For live testing send LINK plus a test Settings code, then “Ingatkan saya 10 menit lagi untuk cek invoice”. Check one saved task, replay the same event to verify deduplication and run the authenticated check-reminders job against test data. Verify one reminder and silence for a second unlisted phone. Only phone JIDs are supported. LID-only chats, groups and media are ignored. Disable the webhook, unlink the device and remove preview variables after testing.
