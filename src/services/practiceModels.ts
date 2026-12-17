// The installed SDK forwards output_config in the request body. Keep provider
// options per model, as Sonnet 5.5 rejects the old disabled-thinking setting.
export const COACH = { model: 'claude-sonnet-5-5', output_config: { effort: 'medium' } } as const;
export const INTERVIEWER = { model: 'claude-haiku-5-5', output_config: { effort: 'low' } } as const;
export const TRANSCRIBER = 'gpt-transcribe';
