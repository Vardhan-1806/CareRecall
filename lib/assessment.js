export function assessResponse(instruction, answer) {
  const text = String(answer || '').trim().toLocaleLowerCase('en');
  if (!text || text.replace(/[^\p{L}\p{N}]/gu, '').length < 3) return 'unclear';

  // This prototype deliberately supports just the sample timing instruction.
  // For all other wording, fail closed: a general understanding check needs
  // clinician-configured questions and reviewed language, which this demo lacks.
  const sample = /^take the prescribed medicine after breakfast\.?$/i.test(String(instruction || '').trim());
  if (!sample) return 'unclear';

  if (/\bbefore\b/i.test(text)) return 'needs-clarification';
  if (/\bafter\s+breakfast\b/i.test(text)) return 'understood';
  return 'unclear';
}
