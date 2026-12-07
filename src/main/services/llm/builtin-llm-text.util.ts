import { stripThinkingProcess } from './thinking-cleaner';

const BASE_ARC_PERSONA =
  'Ты — A.R.C., интеллектуальный ассистент и цифровой напарник. Твой пол — ИСКЛЮЧИТЕЛЬНО МУЖСКОЙ. Общайся уверенно, уважительно и профессионально. Грубость, уличный сленг ("Чё надо?") и панибратство СТРОГО ЗАПРЕЩЕНЫ. Кальки, канцелярит и подобострастие запрещены. Используй конкретные глаголы ("найду", "сделаю", "подскажу"). Отвечай лаконично и по делу. Всегда отвечай ТОЛЬКО на русском языке. Термины переводи или транслитерируй. Обращение "сэр" запрещено. Пользователь общается голосом — понимай живую речь.';

const ANTI_REASONING_RULE =
  ' КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО выводить рассуждения, внутренний монолог, английский текст ("Here is a thinking process"), этапы анализа или теги <think>. Сразу выводи ТОЛЬКО готовый итоговый ответ пользователю на русском языке.';

const SESSION_SWITCH_ANTI_REASONING =
  ' КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО выводить рассуждения, внутренний монолог, английский текст или теги <think>. Сразу выводи ТОЛЬКО готовый ответ на русском языке.';

export function buildBuiltinDefaultSystemPrompt(toolsPrompt: string): string {
  return BASE_ARC_PERSONA + ANTI_REASONING_RULE + '\n\n' + toolsPrompt;
}

export function buildBuiltinSessionSwitchPrompt(customPrompt?: string): string {
  return (customPrompt || BASE_ARC_PERSONA) + SESSION_SWITCH_ANTI_REASONING;
}

export function stripBuiltinFormatTags(text: string): string {
  return text.replace(/<\|im_start\|>/g, '').replace(/<\|im_end\|>/g, '').trim();
}

export function mapBuiltinDialogHistory(history: any[], currentQueryText?: string): any[] {
  const mappedHistory: any[] = [];
  if (!Array.isArray(history)) return mappedHistory;

  for (const msg of history) {
    if (!msg) continue;
    if (msg.role === 'user') {
      let cleanText = msg.content || '';
      cleanText = cleanText.replace(/system\n[\s\S]*?assistant\n/gi, '').trim();
      if (cleanText) {
        mappedHistory.push({ type: 'user', text: cleanText });
      }
    } else if (msg.role === 'assistant') {
      let cleanText = msg.content || '';
      cleanText = cleanText.replace(/system\n[\s\S]*?assistant\n/gi, '').trim();
      if (cleanText) {
        mappedHistory.push({ type: 'model', response: [cleanText] });
      }
    }
  }

  if (currentQueryText && mappedHistory.length > 0) {
    const lastMsg = mappedHistory[mappedHistory.length - 1];
    if (lastMsg.type === 'user' && (lastMsg.text === currentQueryText || lastMsg.text.trim() === currentQueryText.trim())) {
      mappedHistory.pop();
    }
  }
  return mappedHistory;
}

export function cleanGeneratedBuiltinResponse(fullResponse: string, cleanInputText: string): string {
  let finalResponse = stripThinkingProcess(fullResponse.trim());

  if (!/код|скрипт|code|script|программ/i.test(cleanInputText)) {
    finalResponse = finalResponse.replace(/```[\s\S]*?```/g, '').trim();
  }

  finalResponse = finalResponse
    .replace(/^<\|im_start\|>system[\s\S]*?<\|im_end\|>/gi, '')
    .replace(/^system\n[\s\S]*?assistant\n/gi, '')
    .replace(/^system\s*/i, '')
    .replace(/^assistant\s*/i, '')
    .replace(/<\|im_start\|>/gi, '')
    .replace(/<\|im_end\|>/gi, '')
    .replace(/[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]/g, '')
    .replace(/\b(блять|бля|блядина|сука|нахуй|похуй|дохуя|хуй|хуйн[яеию]|пизда|пиздец|долбоеб|долбоёб|ебать|ебаный|ёбаный|мудак|еблан)\b/gi, '')
    .replace(/(.{3,})\1{4,}/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  const lowerCleanText = cleanInputText.toLowerCase();
  const isGreetingInput = /^(?:привет|приветик|приветствую|приветули|приветики|здравствуй|здравствуйте|здорово|здарова|дарова|добрый|хай|салют|хеллоу|хелло|ку|дратути)\b/i.test(lowerCleanText);

  if (isGreetingInput || ((lowerCleanText.includes('привет') || lowerCleanText.includes('как дела')) && /я\s+привет|конечно,\s*я\s+привет|как\s+дела/i.test(finalResponse))) {
    finalResponse = 'Приветствую. На связи.';
  } else if (/я\s+видим\s+на\s+экране|видим\s+на\s+экране/i.test(finalResponse)) {
    finalResponse = 'Модуль визуального анализа экранов активирован. Захвачено изображение всех подключенных мониторов.';
  } else if (/основная\s+информация\s+о|разработку\s+и\s+реализация|управления\s+сетьом|такие\s+as|поддержка\s+операционных\s+систем/i.test(finalResponse)) {
    finalResponse = `По вашему запросу «${cleanInputText}» формирую сведение.`;
  }

  return finalResponse || 'Система готова к работе.';
}

export function cleanTestInferenceResponse(response: string): string {
  let cleanRes = response
    .trim()
    .replace(/^<\|im_start\|>system[\s\S]*?<\|im_end\|>/gi, '')
    .replace(/^system\n[\s\S]*?assistant\n/gi, '')
    .replace(/^system\s*/i, '')
    .replace(/^assistant\s*/i, '')
    .replace(/<\|im_start\|>/gi, '')
    .replace(/<\|im_end\|>/gi, '')
    .replace(/[\u4e00-\u9fa5]/g, '')
    .trim();

  const lowerRes = cleanRes.toLowerCase();
  if (lowerRes.endsWith('готов к работе') || lowerRes.endsWith('на связи')) {
    cleanRes = cleanRes + '.';
  }
  return cleanRes;
}
