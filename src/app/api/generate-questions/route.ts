import { verifiedAccount, canStartPractice } from '@/services/practiceServer';
import { MAX_CONTEXT_CHARS } from '@/utils/practiceLimits';
import { NextRequest, NextResponse } from 'next/server';
import { generateQuestions } from '@/services/claude';
import { SessionContext, GenerateQuestionsResponse } from '@/types/interview';
import rateLimiter, { RateLimitPresets, formatResetTime } from '@/middleware/rateLimiter';

export async function POST(request: NextRequest) {
  try {
    const account = await verifiedAccount(request);
    if (!account) return NextResponse.json({ error: 'Please sign in to continue.' }, { status: 401 });
    const userKey = 'questions:' + account.user.id;
    const rateLimit = rateLimiter.check(userKey, RateLimitPresets.AI_ENDPOINT);

    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: 'Rate limit exceeded',
          message: `Too many requests. Please try again in ${formatResetTime(rateLimit.resetAt)}`,
          retryAfter: rateLimit.resetAt,
        },
        {
          status: 429,
          headers: {
            'X-RateLimit-Limit': String(RateLimitPresets.AI_ENDPOINT.maxRequests),
            'X-RateLimit-Remaining': String(rateLimit.remaining),
            'X-RateLimit-Reset': String(rateLimit.resetAt),
          },
        }
      );
    }

    // Parse request body
    const body: SessionContext | null = await request.json().catch(() => null);
    if (!body || (body.mode != null && !['single', 'mock'].includes(body.mode)) || (body.context != null && (typeof body.context !== 'string' || body.context.length > MAX_CONTEXT_CHARS))
      || (body.difficulty != null && !['beginner', 'intermediate', 'advanced'].includes(body.difficulty))) {
      return NextResponse.json({ error: 'Check the description and keep it under 20,000 characters.' }, { status: 400 });
    }

    // Validate required fields (context is optional — users can leave it blank)
    if (!body.sessionType) {
      return NextResponse.json(
        {
          error: 'Missing required field: sessionType is required',
          questions: []
        },
        { status: 400 }
      );
    }

    // Validate session type
    const validTypes = ['job-interview', 'internship-interview', 'presentation'];
    if (!validTypes.includes(body.sessionType)) {
      return NextResponse.json(
        {
          error: `Invalid session type. Must be one of: ${validTypes.join(', ')}`,
          questions: []
        },
        { status: 400 }
      );
    }

    // Generate questions using Claude
    const allowed = await canStartPractice(account);
    if (allowed === null) {
      return NextResponse.json({ error: 'Unable to check your plan. Please try again.' }, { status: 503 });
    }
    if (!allowed) {
      return NextResponse.json({ error: 'You have used your three free sessions.' }, { status: 403 });
    }
    const questions = await generateQuestions({
      sessionType: body.sessionType, mode: body.mode, context: body.context ?? '', difficulty: body.difficulty,
    });

    // Prepare response
    const response: GenerateQuestionsResponse = {
      questions,
      sessionType: body.sessionType,
      generatedAt: new Date().toISOString(),
    };

    return NextResponse.json(response, { status: 200 });

  } catch {
    console.error('generate-questions request failed');
    return NextResponse.json({ error: 'Unable to process this request. Please try again.' }, { status: 500 });
  }
}

// Handle unsupported methods
export async function GET() {
  return NextResponse.json(
    { error: 'Method not allowed. Use POST to generate questions.' },
    { status: 405 }
  );
}
