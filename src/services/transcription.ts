import { TRANSCRIBER } from './practiceModels';
import { recordingSeconds } from '@/utils/recording';
import OpenAI from 'openai';

// Initialize OpenAI client
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY, maxRetries: 0, timeout: 25_000,
});

export interface TranscriptionResult {
  text: string;
  duration?: number;
  language?: string;
}

/**
 * Transcribe audio file to text for coaching
 * @param audioFile - The audio file to transcribe (WebM, MP3, etc.)
 * @param options - Optional transcription parameters
 * @returns Transcription result with text and metadata
 */
export async function transcribeAudio(
  audioFile: File | Blob,
  options?: {
    language?: string;
  }
): Promise<TranscriptionResult> {
  try {
    // Convert Blob to File if needed
    const file = audioFile instanceof File
      ? audioFile
      : new File([audioFile], 'audio.webm', { type: 'audio/webm' });

    const transcription = await openai.audio.transcriptions.create({
      file, model: TRANSCRIBER, language: options?.language,
      // Avoid feeding a question back as possible speech or prompting it to answer.
      prompt: 'Transcribe the speaker verbatim in the original language. Keep false starts, repetitions and hesitations including um and uh. Do not add words during silence.',
      response_format: 'json',
    });
    const usage = transcription.usage;
    return {
      text: transcription.text.trim(),
      duration: recordingSeconds(usage?.type === 'duration' ? usage.seconds : undefined),
      language: options?.language,
    };
  } catch {
    throw new Error('Failed to transcribe audio. Please try again.');
  }
}
