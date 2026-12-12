/** Legacy waitlist intake and browser signup invitation. */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { TRIAL_SESSION_LIMIT } from '@/utils/practiceLimits';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

// CORS headers for the marketing site.
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': 'https://pitcht.us',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

// Handle preflight requests from the browser
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(request: NextRequest) {
  try {
    const { email } = await request.json();

    // Basic validation
    if (!email || typeof email !== 'string') {
      return NextResponse.json({ error: 'Email is required.' }, { status: 400, headers: CORS_HEADERS });
    }

    const normalized = email.trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(normalized)) {
      return NextResponse.json({ error: 'Please enter a valid email address.' }, { status: 400, headers: CORS_HEADERS });
    }

    // Insert into waitlist (ignore duplicate — user may have already signed up)
    const { error: dbError } = await supabase
      .from('waitlist')
      .insert({ email: normalized, source: 'mobile_download' })
      .select()
      .single();

    if (dbError && dbError.code !== '23505') {
      // 23505 = unique_violation (already on list) — not a real error
      console.error('Waitlist DB error:', dbError);
      return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500, headers: CORS_HEADERS });
    }

    // Send email via Resend
    const resendApiKey = process.env.RESEND_API_KEY;
    if (resendApiKey) {
      const emailHtml = buildEmailHtml();
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: 'Pitcht <contact@pitcht.us>',
          to: normalized,
          subject: 'Practice with Pitcht in your browser',
          html: emailHtml,
        }),
      });

      if (!res.ok) {
        const err = await res.text();
        console.error('Resend error:', err);
        // Don't fail the request — email is a nice-to-have, DB insert is the critical part
      }
    } else {
      console.warn('RESEND_API_KEY not set — skipping email send');
    }

    return NextResponse.json({ success: true }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('Waitlist route error:', error);
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500, headers: CORS_HEADERS });
  }
}

// Keep recipient data and environment settings out of the HTML and its links.
function buildEmailHtml(): string {
  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Practice with Pitcht in your browser</title>
</head>
<body style="margin:0;padding:0;background:#0a0908;font-family:'Inter',Arial,sans-serif;color:#ffffff;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#0a0908;padding:48px 24px;">
    <tr>
      <td align="center">
        <table width="100%" style="max-width:560px;" cellpadding="0" cellspacing="0">

          <!-- Logo -->
          <tr>
            <td style="padding-bottom:32px;" align="center">
              <table cellpadding="0" cellspacing="0" style="display:inline-table;">
                <tr>
                  <td style="vertical-align:middle;padding-right:8px;">
                    <svg width="24" height="24" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path d="M3 13 C6 8, 13 8, 16 13 C13 18, 6 18, 3 13 Z" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
                      <path d="M16 13 C19 8, 26 8, 29 13 C26 18, 19 18, 16 13 Z" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
                      <path d="M10 23 Q16 27 22 23" stroke="#ffffff" stroke-width="2" stroke-linecap="round" fill="none"/>
                    </svg>
                  </td>
                  <td style="vertical-align:middle;">
                    <span style="font-size:22px;font-weight:700;color:#ffffff;letter-spacing:-0.5px;">Pitcht</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Headline -->
          <tr>
            <td style="background:#171615;border-radius:16px;padding:40px 36px;">
              <h1 style="margin:0 0 12px 0;font-size:28px;font-weight:700;line-height:1.2;color:#ffffff;letter-spacing:-0.5px;">
                Practice your next interview out loud
              </h1>
              <p style="margin:0 0 32px 0;font-size:16px;line-height:1.6;color:rgba(255,255,255,0.65);">
                Create a Pitcht account in your browser. Each account includes ${TRIAL_SESSION_LIMIT} free practice sessions in total. No credit card required.
              </p>

              <!-- CTA button -->
              <table cellpadding="0" cellspacing="0" style="margin-bottom:32px;">
                <tr>
                  <td>
                    <a href="https://app.pitcht.us/?signup=true"
                       style="display:inline-block;padding:14px 28px;background:#ffffff;color:#0f0f0f;
                              font-size:15px;font-weight:600;text-decoration:none;border-radius:10px;
                              white-space:nowrap;">
                      Create a free account
                    </a>
                  </td>
                </tr>
              </table>

              <!-- Instruction -->
              <p style="margin:0 0 8px 0;font-size:15px;line-height:1.6;color:rgba(255,255,255,0.65);">
                Already have an account? <a href="https://app.pitcht.us/" style="color:#ffffff;font-weight:600;text-decoration:underline;">Open Pitcht</a> and sign in.
              </p>
            </td>
          </tr>

          <!-- Feature highlights -->
          <tr>
            <td style="padding:32px 0 0 0;">
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="padding:16px;background:#171615;border-radius:10px;margin-bottom:8px;">
                    <p style="margin:0;font-size:14px;color:rgba(255,255,255,0.5);">How to practice</p>
                  </td>
                </tr>
              </table>
              <table width="100%" cellpadding="0" cellspacing="12">
                <tr>
                  <td style="padding:12px 0;border-bottom:1px solid rgba(255,255,255,0.08);font-size:14px;color:rgba(255,255,255,0.75);">
                    → Paste a job or internship posting. AI uses it to write practice questions.
                  </td>
                </tr>
                <tr>
                  <td style="padding:12px 0;border-bottom:1px solid rgba(255,255,255,0.08);font-size:14px;color:rgba(255,255,255,0.75);">
                    → Use your camera and microphone to record an answer. Pitcht saves the audio and video to your account.
                  </td>
                </tr>
                <tr>
                  <td style="padding:12px 0;border-bottom:1px solid rgba(255,255,255,0.08);font-size:14px;color:rgba(255,255,255,0.75);">
                    → AI transcribes your audio and gives feedback on your answer and delivery.
                  </td>
                </tr>
                <tr>
                  <td style="padding:12px 0;font-size:14px;color:rgba(255,255,255,0.75);">
                    → Replay your answer in History and choose one thing to change next time.
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding-top:40px;text-align:center;">
              <p style="margin:0;font-size:12px;color:rgba(255,255,255,0.3);line-height:1.6;">
                This email address was submitted to the Pitcht waitlist. If you didn’t request this email, you can ignore it.<br/>
                © ${new Date().getFullYear()} Pitcht. All rights reserved.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();
}

export async function GET() {
  return NextResponse.json({ error: 'Method not allowed. Use POST.' }, { status: 405, headers: CORS_HEADERS });
}
