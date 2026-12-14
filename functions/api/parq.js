// POST /api/parq — emails a signed PAR-Q PDF to Will.
//
// Setup (Cloudflare dashboard > Workers & Pages > your Pages project > Settings > Variables and secrets):
//   RESEND_API_KEY  (secret)  API key from resend.com
//   PARQ_TO         (text)    the address the PDFs go to. Until you verify a domain in Resend,
//                             this must be the email you signed up to Resend with.
//   PARQ_FROM       (optional) e.g. "Rebuilt By Scarbs <forms@rebuiltbyscarbs.co.uk>" once the
//                             domain is verified in Resend. Defaults to Resend's test sender.

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function onRequestGet({ env }) {
  return json({ status: env.RESEND_API_KEY && env.PARQ_TO ? 'ready' : 'not configured' });
}

export async function onRequestPost({ request, env }) {
  if (!env.RESEND_API_KEY || !env.PARQ_TO) return json({ ok: false, error: 'not_configured' }, 503);

  // Only accept submissions from this site's own pages.
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ ok: false, error: 'bad_origin' }, 403);

  if (Number(request.headers.get('Content-Length') || 0) > 6_000_000) return json({ ok: false, error: 'too_large' }, 413);

  let b;
  try { b = await request.json(); } catch { return json({ ok: false, error: 'bad_json' }, 400); }

  if (b.website) return json({ ok: true }); // honeypot filled in: a bot, drop it quietly

  const name = String(b.name || '').trim().slice(0, 120);
  const email = String(b.email || '').trim().slice(0, 200);
  const pdf = String(b.pdf || '');
  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ ok: false, error: 'bad_fields' }, 400);
  if (!pdf.startsWith('JVBER') || pdf.length > 5_500_000) return json({ ok: false, error: 'bad_pdf' }, 400); // JVBER = "%PDF"

  const yes = Array.isArray(b.yes) ? b.yes.filter(n => Number.isInteger(n) && n >= 1 && n <= 6) : [];
  const areas = Array.isArray(b.areas) ? b.areas.slice(0, 40).map(a => String(a).slice(0, 40)) : [];
  const filename = (String(b.filename || '').replace(/[^\p{L}\p{N} _.-]/gu, '').slice(0, 120) || 'PAR-Q.pdf').replace(/(\.pdf)?$/i, '.pdf');

  const flag = yes.length ? `YES to question${yes.length > 1 ? 's' : ''} ${yes.join(', ')}` : 'No to all health questions';
  const subject = `PAR-Q signed: ${name}${yes.length ? ' (check answers)' : ''}`;
  const lines = [
    `${name} has signed their PAR-Q.`,
    '',
    `Email: ${email}`,
    `Health questions: ${flag}`,
    `Problem areas: ${areas.length ? areas.join(', ') : 'none marked'}`,
    '',
    'The signed PDF is attached. Reply to this email to reach them.',
  ];
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#13201E">
<p><strong>${esc(name)}</strong> has signed their PAR-Q.</p>
<p>Email: ${esc(email)}<br>
Health questions: <strong style="color:${yes.length ? '#6B4E12' : '#008080'}">${esc(flag)}</strong><br>
Problem areas: ${areas.length ? esc(areas.join(', ')) : 'none marked'}</p>
<p>The signed PDF is attached. Reply to this email to reach them.</p></div>`;

  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.PARQ_FROM || 'Rebuilt By Scarbs <onboarding@resend.dev>',
      to: [env.PARQ_TO],
      reply_to: email,
      subject,
      text: lines.join('\n'),
      html,
      attachments: [{ filename, content: pdf }],
    }),
  });

  if (!r.ok) {
    console.log('Resend error', r.status, await r.text());
    return json({ ok: false, error: 'send_failed' }, 502);
  }
  return json({ ok: true });
}
