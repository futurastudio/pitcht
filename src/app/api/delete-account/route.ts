import { NextResponse } from 'next/server';

// Until media cleanup and billing can be coordinated safely, never perform a
// partial deletion. Older clients must also receive an explicit failure.
export async function POST() {
  return NextResponse.json({
    error: 'Self-service deletion unavailable',
    message: 'Email contact@pitcht.us from your account address to request deletion. Manage billing separately in Settings.',
  }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
}
