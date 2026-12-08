import { Message } from '../runtime/types.js';

export interface CompactionOptions {
  maxRecentMessages?: number;
  maxTotalChars?: number;
  summarizer?: (oldMessages: Message[]) => Promise<string> | string;
}

export interface CompactionResult {
  compacted: boolean;
  messages: Message[];
  summarizedCount: number;
  estimatedChars: number;
}

function messageChars(m: Message): number {
  return (m.parts || []).reduce((acc, p: any) => acc + String(p?.text || JSON.stringify(p || '')).length, 0);
}

function defaultSummarize(oldMessages: Message[]): string {
  const lines = oldMessages.slice(-20).map((m) => {
    const txt = (m.parts || []).map((p: any) => p?.text || '').join(' ').replace(/\s+/g, ' ').trim();
    return `- [${m.role}]: ${txt.slice(0, 140)}`;
  });
  return `[CONVERSATION SUMMARY (${oldMessages.length} earlier turns)]\n${lines.join('\n')}`;
}

/**
 * Compacts long conversation histories into a rolling summary while preserving
 * the most recent turns verbatim to stay within context budget (F2).
 */
export async function compactConversationHistory(
  history: Message[],
  options: CompactionOptions = {}
): Promise<CompactionResult> {
  const maxRecent = options.maxRecentMessages ?? 16;
  const maxTotalChars = options.maxTotalChars ?? 24_000;

  const totalChars = history.reduce((acc, m) => acc + messageChars(m), 0);
  if (history.length <= maxRecent && totalChars <= maxTotalChars) {
    return {
      compacted: false,
      messages: history,
      summarizedCount: 0,
      estimatedChars: totalChars
    };
  }

  const splitIdx = Math.max(1, history.length - maxRecent);
  const older = history.slice(0, splitIdx);
  const recent = history.slice(splitIdx);

  const summaryText = options.summarizer
    ? await options.summarizer(older)
    : defaultSummarize(older);

  const summaryMsg: Message = {
    role: 'user',
    parts: [{ text: summaryText }]
  };

  const result = [summaryMsg, ...recent];
  const estimatedChars = result.reduce((acc, m) => acc + messageChars(m), 0);

  return {
    compacted: true,
    messages: result,
    summarizedCount: older.length,
    estimatedChars
  };
}
