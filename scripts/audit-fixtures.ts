// Exercise each supported practice mode and check relevance without extra AI calls.

export interface Fixture {
  id: string;
  sessionType: 'job-interview' | 'internship-interview' | 'presentation';
  jd: string;
  probeKeywords: string[];   // at least ONE must appear in the generated questions
}

export const FIXTURES: Fixture[] = [
  {
    id: 'student-events',
    sessionType: 'internship-interview',
    jd: 'Summer data science internship. Use spreadsheets and attendance surveys to plan campus events.',
    probeKeywords: ['student', 'data', 'intern', 'survey', 'attendance', 'event', 'campus'],
  },
  {
    id: 'frontend-eng',
    sessionType: 'job-interview',
    jd: `We are hiring a Senior Frontend Engineer to lead our React and TypeScript
work. You will own our component library, improve performance on our Next.js
app (hydration, Core Web Vitals, bundle size), and collaborate with designers
on accessible interfaces. 5+ years of frontend experience required.`,
    probeKeywords: ['react', 'typescript', 'next', 'performance', 'component', 'accessibility', 'frontend'],
  },
  {
    id: 'product-manager',
    sessionType: 'job-interview',
    jd: `Senior Product Manager, Growth. Own our activation funnel end-to-end.
Run experiments, define north-star metrics, partner with engineering and
design. You should be comfortable with SQL, A/B testing methodology, and
writing PRDs. Previous B2C subscription experience preferred.`,
    probeKeywords: ['product', 'growth', 'activation', 'experiment', 'metric', 'funnel', 'a/b', 'prd'],
  },
  {
    id: 'q4-roadmap',
    sessionType: 'presentation',
    jd: `Q4 Product Roadmap presentation to the executive team.
Need to cover: prioritization framework, three key bets, resourcing asks,
success metrics, and risk mitigation.`,
    probeKeywords: ['roadmap', 'priorit', 'metric', 'resource', 'risk', 'bet', 'q4'],
  },
];

export function pickFixture(runIndex: number): Fixture {
  return FIXTURES[runIndex % FIXTURES.length];
}
