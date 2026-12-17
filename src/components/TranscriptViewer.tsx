/**
 * TranscriptViewer Component
 * Displays transcribed text with highlighted filler words
 */

import { hesitationParts } from '@/services/speechAnalyzer';

interface TranscriptViewerProps {
    transcript: string;
    duration?: number;
    highlightFillerWords?: boolean;
}

export default function TranscriptViewer({
    transcript,
    duration,
    highlightFillerWords = true
}: TranscriptViewerProps) {
    const parts = highlightFillerWords ? hesitationParts(transcript) : [transcript];
    const fillerCount = (parts.length - 1) / 2;
    const wordCount = transcript.split(/\s+/).filter(w => w.length > 0).length;

    return (
        <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-4 sm:p-6 shadow-xl">
            {/* Header */}
            <div className="flex flex-wrap items-center gap-2 justify-between mb-4 pb-4 border-b border-white/10">
                <h3 className="text-white font-semibold text-lg">Transcript</h3>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    {duration != null && duration > 0 && (
                        <div className="text-white/60">
                            <span className="font-medium text-white/80">{Math.round(duration)}s</span> duration
                        </div>
                    )}
                    <div className="text-white/60">
                        <span className="font-medium text-white/80">{wordCount}</span> words
                    </div>
                    {highlightFillerWords && fillerCount > 0 && (
                        <div className="text-yellow-200/80">
                            <span className="font-medium text-yellow-200">{fillerCount}</span> possible fillers
                        </div>
                    )}
                </div>
            </div>

            {/* Transcript Text */}
            <div className="text-white/90 leading-relaxed text-base space-y-2">
                {transcript ? (
                    <p className="whitespace-pre-wrap">
                        {parts.map((part, index) => index % 2 === 0 ? part :
                            <mark key={index} className="rounded bg-yellow-400/30 text-yellow-200">{part}</mark>)}
                    </p>
                ) : (
                    <p className="text-white/50 italic">No transcript available</p>
                )}
            </div>

            {/* Legend for highlighted words */}
            {highlightFillerWords && fillerCount > 0 && (
                <div className="mt-4 pt-4 border-t border-white/10">
                    <div className="flex items-center gap-2 text-sm text-white/60">
                        <div className="w-3 h-3 bg-yellow-400/30 rounded"></div>
                        <span>Highlighted words are possible hesitations. Listen back to check.</span>
                    </div>
                </div>
            )}
        </div>
    );
}
