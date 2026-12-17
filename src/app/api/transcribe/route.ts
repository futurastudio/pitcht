import { verifiedAccount } from '@/services/practiceServer';
import { MAX_AUDIO_BYTES } from '@/utils/practiceLimits';
import { NextRequest, NextResponse } from 'next/server';
import { transcribeAudio } from '@/services/transcription';
import { recordingSeconds } from '@/utils/recording';
import { analyzeSpeech } from '@/services/speechAnalyzer';
import rateLimiter, { RateLimitPresets, formatResetTime } from '@/middleware/rateLimiter';

export async function POST(request: NextRequest) {
  try {
    const account = await verifiedAccount(request);
    if (!account) return NextResponse.json({ error: 'Please sign in to continue.' }, { status: 401 });
    const userKey = 'transcription:' + account.user.id;
    const rateLimit = rateLimiter.check(userKey, RateLimitPresets.TRANSCRIBE);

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
            'X-RateLimit-Limit': String(RateLimitPresets.TRANSCRIBE.maxRequests),
            'X-RateLimit-Remaining': String(rateLimit.remaining),
            'X-RateLimit-Reset': String(rateLimit.resetAt),
          },
        }
      );
    }

    if (Number(request.headers.get('content-length')) > MAX_AUDIO_BYTES + 65536) {
      return NextResponse.json({ error: 'Audio exceeds the 4 MiB upload limit.' }, { status: 413 });
    }
    const formData = await request.formData().catch(() => null);
    const audioFile = formData?.get('audio');
    const language = formData?.get('language');
    const prompt = formData?.get('prompt');
    if (!(audioFile instanceof File) || !audioFile.size ||
      (language != null && (typeof language !== 'string' || !/^[a-z]{2}$/i.test(language))) ||
      (prompt != null && (typeof prompt !== 'string' || prompt.length > 1000))) {
      return NextResponse.json({ error: 'Check the audio file and transcription options.' }, { status: 400 });
    }
    if (audioFile.size > MAX_AUDIO_BYTES) {
      return NextResponse.json({ error: 'Audio exceeds the 4 MiB upload limit.' }, { status: 413 });
    }

    // Validate file type
    const validMimeTypes = [
      'audio/webm',
      'audio/mpeg',
      'audio/mp4',
      'audio/wav',
      'audio/ogg',
      'video/webm', // Some browsers record video with audio
    ];

    if (!validMimeTypes.includes(audioFile.type.split(';')[0])) {
      return NextResponse.json(
        {
          error: `Invalid file type: ${audioFile.type}. Supported types: ${validMimeTypes.join(', ')}`,
          transcript: '',
        },
        { status: 400 }
      );
    }

    const measured = formData?.get('duration');
    const result = await transcribeAudio(audioFile, {
      language: language || undefined,
    });

    const duration = recordingSeconds(typeof measured === 'string' ? Number(measured) : undefined, result.duration);
    const speechMetrics = analyzeSpeech(result.text, duration);

    // Return transcription result with speech metrics
    return NextResponse.json(
      {
        transcript: result.text,
        duration,
        language: result.language,
        speechMetrics: {
          wordsPerMinute: speechMetrics.wordsPerMinute,
          fillerWordCount: speechMetrics.fillerWordCount,
          clarityScore: speechMetrics.clarityScore,
          pacingScore: speechMetrics.pacingScore,
        },
        transcribedAt: new Date().toISOString(),
      },
      { status: 200 }
    );

  } catch {
    console.error('transcribe request failed');
    return NextResponse.json({ error: 'Unable to process this request. Please try again.' }, { status: 500 });
  }
}

// Handle unsupported methods
export async function GET() {
  return NextResponse.json(
    { error: 'Method not allowed. Use POST to transcribe audio.' },
    { status: 405 }
  );
}
