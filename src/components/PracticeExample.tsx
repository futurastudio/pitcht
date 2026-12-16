'use client';

import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { trackEvent } from '@/utils/analytics';
import type { SessionType } from '@/types/interview';

const examples = {
  "internship-interview": {
    "topic": "Marketing internship · Campus club",
    "question": "Tell me about a time you got more people involved.",
    "first": "We promoted our club workshop and more people showed up the second time.",
    "tip": "“We promoted” hides your contribution. What did you notice, what did you change, and how could you tell it helped?",
    "second": "I asked classmates why they missed our workshop. It overlapped with a required lab, so I moved the next one to lunch. Two students who’d missed the first session came to the second.",
    "change": "You found the scheduling conflict, made a decision and gave a concrete sign that it helped."
  },
  "job-interview": {
    "topic": "First analyst role · Capstone project",
    "question": "How did you catch a mistake before it affected a decision?",
    "first": "We checked the data carefully and made sure the numbers were accurate.",
    "tip": "“Checked the data” leaves out the method. Name one check you ran and what it changed.",
    "second": "Our survey total was higher than the class enrollment. I compared response IDs and found duplicate entries. After I removed them, our two most popular options were tied, so we presented both.",
    "change": "The interviewer can now follow your reasoning from an odd total to a different recommendation."
  },
  "presentation": {
    "topic": "Project presentation · Student council",
    "question": "Open a pitch for a change you want the council to approve.",
    "first": "Today I’ll share the work our group has done on improving study spaces.",
    "tip": "Give your audience the decision up front. What exactly are you asking them to approve?",
    "second": "Please keep the library open one hour later during finals. Our group can staff the welcome desk for a one-week trial.",
    "change": "The opening now names the decision, the time frame and who will help carry it out."
  }
} as const;

export default function PracticeExample({ role, onTry }: { role: SessionType; onTry: (topic: string) => void }) {
  const [step, setStep] = useState(0);
  const example = examples[role];
  const advance = () => {
    trackEvent('example_step', { session_type: role, step: step + 1 });
    setStep(step + 1);
  };
  return <div className="space-y-4">
    <div className="flex items-center justify-between gap-2 text-xs font-medium text-sky-200">
      <p>Sample question · {example.topic}</p>
      <span className="shrink-0 tabular-nums">{step + 1} / 3</span>
    </div>
    <h2 className="text-xl font-medium leading-snug tracking-tight sm:text-2xl">{example.question}</h2>
    <div aria-live="polite" className="space-y-3 border-t border-white/15 pt-4 text-sm leading-6 text-white/80">
      <div><h3 className="text-xs font-semibold text-white/60">First take</h3><p>“{example.first}”</p></div>
      {step >= 1 && <div className="rounded-2xl bg-sky-200/10 p-3 text-sky-100">
        <h3 className="text-xs font-semibold text-sky-200">Coaching tip</h3><p>{example.tip}</p>
      </div>}
      {step === 2 && <>
        <div><h3 className="text-xs font-semibold text-emerald-200">Second take</h3><p>“{example.second}”</p></div>
        <div><h3 className="font-semibold text-white">What changed</h3><p>{example.change}</p></div>
      </>}
    </div>
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <button className="flex min-h-11 items-center gap-2 rounded-full bg-sky-200 px-4 font-semibold text-slate-950 hover:bg-sky-100"
        onClick={() => {
          if (step < 2) return advance();
          trackEvent('example_practice_clicked', { session_type: role });
          onTry(example.topic);
        }}>
        {step === 0 ? 'Show coaching tip' : step === 1 ? 'See the second take' : 'Try this topic'} <ArrowRight size={16} />
      </button>
      {step > 0 && <button className="min-h-11 px-1 text-white/80 underline underline-offset-4" onClick={() => setStep(step - 1)}>Back</button>}
    </div>
    {step < 2 && <p className="text-xs text-white/60">Explore the example without signing up or recording.</p>}
  </div>;
}
