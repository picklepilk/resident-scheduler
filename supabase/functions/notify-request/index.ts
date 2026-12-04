// Deploy with: supabase functions deploy notify-request
// Then set the secrets once: supabase secrets set RESEND_API_KEY=re_xxx CHIEF_EMAIL=chief@youruh.edu WEBHOOK_SECRET=<random string>
// (generate WEBHOOK_SECRET yourself, e.g. `openssl rand -hex 32` — it's never sent to the
// browser, only shared between the Database Webhook config and this function.)
//
// Receives a Supabase Database Webhook payload (see webhooks.sql) on day_off_requests INSERT and
// UPDATE, and emails the relevant person via Resend. Fails soft — a Resend error is logged, not
// thrown, so a flaky email provider never blocks the underlying database write that triggered it
// (the webhook fires after the write commits).
//
// The function URL is otherwise public (Supabase Edge Functions have no built-in caller
// verification), so anyone who discovers it could POST a forged payload and get it emailed —
// with attacker-controlled dates/reason/decision_note — to a real resident or the chief, using
// this project's own Resend account. WEBHOOK_SECRET closes that: the Database Webhook is
// configured (see webhooks.sql) to send it as a custom header, and this function rejects any
// request that doesn't present it, before touching Resend or the service-role key. An unset
// (empty) WEBHOOK_SECRET refuses every request.

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')!;
const CHIEF_EMAIL = Deno.env.get('CHIEF_EMAIL')!;
const WEBHOOK_SECRET = Deno.env.get('WEBHOOK_SECRET') ?? '';
const FROM_EMAIL = 'requests@resend.dev'; // replace with a verified sending domain once set up in Resend

if (!WEBHOOK_SECRET) console.error('WEBHOOK_SECRET is not set: every request will be refused');

// Constant-time secret check: hash both sides to equal length, then compare without early exit.
// An empty expected or missing supplied value fails at once (leaks nothing about the secret).
async function secretMatches(supplied: string | null, expected: string): Promise<boolean> {
  if (!expected || !supplied) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(supplied)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const datesText = (d: unknown) => (Array.isArray(d) ? d.join(', ') : '');

async function sendEmail(to: string, subject: string, text: string) {
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM_EMAIL, to, subject, text }),
    });
    if (!res.ok) {
      // Log status + the provider's error name only: never the recipient, subject, text or the
      // provider's message (which can echo an address).
      let name = 'unknown';
      try {
        const parsed = await res.json();
        if (typeof parsed?.name === 'string') name = parsed.name.slice(0, 60);
      } catch {
        // unreadable body: keep 'unknown'
      }
      console.error('Resend rejected email:', res.status, name);
    }
  } catch (err) {
    console.error('Resend send failed:', err);
  }
}

Deno.serve(async (req) => {
  if (!(await secretMatches(req.headers.get('x-webhook-secret'), WEBHOOK_SECRET))) {
    return new Response('unauthorized', { status: 401 });
  }
  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return new Response('bad request', { status: 400 });
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return new Response('bad request', { status: 400 });
  }
  const { type, table, record, old_record } = payload as Record<string, any>;
  if (table !== 'day_off_requests') return new Response('ignored', { status: 200 });
  if (!record || typeof record !== 'object') return new Response('ignored', { status: 200 });

  if (type === 'INSERT' && record.status === 'pending') {
    await sendEmail(
      CHIEF_EMAIL,
      'New day-off request submitted',
      `A new day-off request needs review.\nDates: ${datesText(record.dates)}\nReason: ${record.reason || '(none given)'}`
    );
  }

  if (type === 'UPDATE' && old_record?.status === 'pending' && (record.status === 'approved' || record.status === 'denied')) {
    // The Edge Function doesn't have the resident's email directly on this row — look it up via
    // the profiles table (service-role key, bypasses RLS, since this runs server-side).
    let residentEmail: unknown;
    const rid = record.resident_id;
    const ridOk = (typeof rid === 'string' && rid !== '') || (typeof rid === 'number' && Number.isFinite(rid));
    if (!ridOk) console.error('Decision update without resident_id: no email sent');
    else try {
      const profileRes = await fetch(
        `${Deno.env.get('SUPABASE_URL')}/rest/v1/profiles?resident_id=eq.${encodeURIComponent(record.resident_id)}&select=email`,
        { headers: { apikey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}` } }
      );
      if (!profileRes.ok) {
        console.error('Profile lookup failed:', profileRes.status);
      } else {
        const profiles = await profileRes.json();
        residentEmail = profiles?.[0]?.email;
      }
    } catch (err) {
      console.error('Profile lookup threw:', err instanceof Error ? err.name : 'error');
    }
    if (typeof residentEmail === 'string' && residentEmail) {
      await sendEmail(
        residentEmail,
        `Your day-off request was ${record.status}`,
        `Dates: ${datesText(record.dates)}\n${record.decision_note ? `Note from the chief: ${record.decision_note}` : ''}`
      );
    }
  }

  return new Response('ok', { status: 200 });
});
