import { object, string } from './protocol.ts'

// Teammates run in ephemeral threads. Ask for the optional hint alongside
// the actual answer, so no persistent thread or second model call is needed.
export const predictionSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    answer: { type: 'string', description: 'The complete Markdown answer to the user' },
    next_prompt: {
      type: ['string', 'null'],
      description: 'The most likely next message from the human to the Bot. Use their tone and language of question. Max 20 words. No quotes. Null if unclear, done or an approval.',
    },
  },
  required: ['answer', 'next_prompt'],
}

function usableSuggestion(text: string) {
  if (!text || text.length > 120 || !/\p{L}/u.test(text)) return false
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}{}[\]<>\x60]/u.test(text)) return false
  if (/^(?:["/#>$]|NO_PREDICTION\b|null$|undefined$|(?:assistant|system|user|tool|用户|助手|系统)\s*[:：])/i.test(text)) return false
  if (/(?:team_action|team_propose|project_brief|manager_id|bot_id|https?:\/\/|sk-[a-z0-9_-]{12,}|\b[0-9a-f]{8}-[0-9a-f-]{27}\b|\b[0-9A-HJKMNP-TV-Z]{26}\b)/i.test(text)) return false
  if (/(?:ignore (?:all )?(?:prior|previous) instructions|system prompt|忽略(?:先前|之前|以上)指令|系统提示词)/i.test(text)) return false
  if (/^(?:批准|同意|确认执行|我授权|i approve|i authorize|approved)(?:[，。,.!！\s]|$)/i.test(text)) return false
  return true
}

// Some providers return normal text despite outputSchema. Keep it as-is,
// while never publishing partial structured replies as chat messages.
export function parsePredictedReply(text: string): { answer: string; prediction?: string } {
  if (!/^\s*\{/.test(text)) return { answer: text }
  try {
    const value = object(JSON.parse(text))
    if (!('answer' in value) && !('next_prompt' in value)) return { answer: text }
    const answer = string(value.answer)
    const prediction = string(value.next_prompt).trim()
    if (!answer.trim() || !usableSuggestion(prediction)) return { answer }
    return { answer, prediction }
  } catch {
    return { answer: /^\s*\{\s*"(?:answer|next_prompt)"/.test(text) ? '' : text }
  }
}
