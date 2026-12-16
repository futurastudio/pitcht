import { compareTakes } from '@/utils/compareTakes';

type Props = { transcripts: (string | null | undefined)[]; goal?: string };

export default function TakeChanges({ transcripts, goal }: Props) {
  const n = transcripts.length;
  if (n < 2) return null;
  const change = compareTakes(transcripts[n-2], transcripts[n-1]);
  return <section className="my-4 space-y-3 rounded-2xl border border-white/15 bg-white/[0.055] p-5 text-sm leading-6 text-white/85 [overflow-wrap:anywhere]">
    <h2 className="font-semibold text-white">What changed <span className="ml-2 text-xs font-normal text-white/65">Take {n-1} → {n}</span></h2>
    {goal && <p className="text-sky-100"><strong>Previous tip</strong> · {goal}</p>}
    {!change ? <p>Both transcripts are needed to compare the wording. You can still replay the answers.</p> :
      change.kind === 'same' ? <p>The wording stayed the same. Listen for differences in pace and pauses.</p> :
      <div className="space-y-2">
        {change.from && <p><strong className="mr-2 text-white/65">{change.kind === 'removed' ? 'Left out' : 'Before'}</strong>“{change.from}”</p>}
        {change.to && <p><strong className="mr-2 text-emerald-200">{change.kind === 'added' ? 'Added' : 'Now'}</strong>“{change.to}”</p>}
      </div>}
  </section>;
}
