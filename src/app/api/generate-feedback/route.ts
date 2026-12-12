import { verifiedAccount } from '@/services/practiceServer';
import { MAX_CONTEXT_CHARS } from '@/utils/practiceLimits';
import { NextRequest, NextResponse } from 'next/server';
import { generateFeedback } from '@/services/claude';
import { analyzeSpeech } from '@/services/speechAnalyzer';
import type { SessionType } from '@/types/interview';
import type { Diagnosis } from '@/utils/diagnosisTaxonomy';
import rateLimiter, { RateLimitPresets, formatResetTime } from '@/middleware/rateLimiter';

export interface GenerateFeedbackRequest {
  sessionType: SessionType;
  questionText: string;
  transcript: string;
  context: string; // Original job description/presentation topic
  duration?: number;
  // Sprint 4: Video Analysis Metrics
  eyeContactPercentage?: number;
  dominantEmotion?: string;
  presenceScore?: number;
}

export interface GenerateFeedbackResponse {
  overallScore: number;
  contentScore?: number;          // NEW: Content quality score
  communicationScore?: number;    // NEW: Communication effectiveness score
  deliveryScore?: number;         // NEW: Delivery score (pace, presence, etc.)
  summary: string;
  communicationPatterns?: {       // NEW: Communication pattern analysis
    usedStructure?: string;
    clarityLevel?: string;
    concisenessLevel?: string;
    exampleQuality?: string;
  };
  strengths: Array<{ area: string; detail: string }>;
  improvements: Array<{
    area: string;
    detail: string;
    suggestion: string;
    example?: string;             // NEW: Framework-based examples
    priority: 'high' | 'medium' | 'low';
  }>;
  nextSteps: string[];
  diagnosis?: Diagnosis;
  metrics: {
    wordsPerMinute: number;
    fillerWordCount: number;
    clarityScore: number;
    pacingScore: number;
    totalWords: number;
    // Sprint 4: Video metrics
    eyeContactPercentage?: number;
    dominantEmotion?: string;
    presenceScore?: number;
  };
  generatedAt: string;
}

export async function POST(request: NextRequest) {
  try {
    const account = await verifiedAccount(request);
    if (!account) return NextResponse.json({ error: 'Please sign in to continue.' }, { status: 401 });
    const userKey = 'feedback:' + account.user.id;
    const rateLimit = rateLimiter.check(userKey, RateLimitPresets.GENERATE_FEEDBACK);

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
            'X-RateLimit-Limit': String(RateLimitPresets.GENERATE_FEEDBACK.maxRequests),
            'X-RateLimit-Remaining': String(rateLimit.remaining),
            'X-RateLimit-Reset': String(rateLimit.resetAt),
          },
        }
      );
    }

    // Parse request body
    const body: GenerateFeedbackRequest | null = await request.json().catch(() => null);
    if (!body || !['job-interview', 'internship-interview', 'presentation', 'sales-pitch'].includes(body.sessionType)
        || typeof body.questionText !== 'string' || !body.questionText.trim() || body.questionText.length > 5000
        || typeof body.transcript !== 'string' || !body.transcript.trim() || body.transcript.length > 40_000
        || (body.context != null && (typeof body.context !== 'string' || body.context.length > MAX_CONTEXT_CHARS))
        || (body.dominantEmotion != null && (typeof body.dominantEmotion !== 'string' || body.dominantEmotion.length > 60))
        || [body.eyeContactPercentage, body.presenceScore, body.duration].some(n => n != null && !Number.isFinite(n))) {
      return NextResponse.json(
        {
          error: 'Check the question, transcript and interview details.',
        },
        { status: 400 }
      );
    }

    // Analyze speech metrics
    const speechMetrics = analyzeSpeech(body.transcript, body.duration);

    // Generate AI feedback using Claude (with video metrics if available)
    const feedback = await generateFeedback({
      sessionType: body.sessionType,
      question: body.questionText,
      transcript: body.transcript,
      context: body.context || '',
      analysisData: {
        wordsPerMinute: speechMetrics.wordsPerMinute,
        fillerWordCount: speechMetrics.fillerWordCount,
        // Sprint 4: Include video metrics if provided
        eyeContactPercentage: body.eyeContactPercentage,
        dominantEmotion: body.dominantEmotion,
        presenceScore: body.presenceScore,
      },
    });

    // Prepare response
    const response: GenerateFeedbackResponse = {
      ...feedback,
      metrics: {
        wordsPerMinute: speechMetrics.wordsPerMinute,
        fillerWordCount: speechMetrics.fillerWordCount,
        clarityScore: speechMetrics.clarityScore,
        pacingScore: speechMetrics.pacingScore,
        totalWords: speechMetrics.totalWords,
        // Sprint 4: Include video metrics if provided
        eyeContactPercentage: body.eyeContactPercentage,
        dominantEmotion: body.dominantEmotion,
        presenceScore: body.presenceScore,
      },
      generatedAt: new Date().toISOString(),
    };

    return NextResponse.json(response, { status: 200 });

  } catch {
    console.error('generate-feedback request failed');
    return NextResponse.json({ error: 'Unable to process this request. Please try again.' }, { status: 500 });
  }
}

// Handle unsupported methods
export async function GET() {
  return NextResponse.json(
    { error: 'Method not allowed. Use POST to generate feedback.' },
    { status: 405 }
  );
}
