export const BARGE_IN_STOP_WORDS = [
  'стоп',
  'хватит',
  'отмена',
  'замолчи',
  'тихо',
  'выключи',
  'прекрати',
  'заткнись',
  'молчи',
  'пауза',
  'заглуши',
  'stop',
  'cancel',
  'cnjg'
];

export const isMediaPauseCommand = (text: string): boolean => {
  const lower = text.toLowerCase().trim();
  if (!lower) return false;
  return /(?:поставь\s+(?:музыку|трек|песню)?\s*на\s*паузу|музыку\s*на\s*паузу|останови\s+музыку|выключи\s+музыку|выруби\s+музыку|выключи\s+трек|пауза\s+музык[а-я]|останови\s+воспроизведение)/i.test(lower);
};

export const checkBargeInStop = (text: string): boolean => {
  const lower = text.toLowerCase().trim();
  if (!lower) return false;

  if (isMediaPauseCommand(lower) || /(?:музык|трек|песн|плеер|вк\b|vk\b)/i.test(lower)) {
    return false;
  }

  let withoutWake = lower;
  const wakeWords = ['арк', 'arc', 'а.р.к.', 'a.r.c.'];
  for (const w of wakeWords) {
    if (withoutWake.startsWith(w + ' ')) {
      withoutWake = withoutWake.substring(w.length + 1).trim();
      break;
    } else if (withoutWake === w) {
      withoutWake = '';
      break;
    }
  }

  return BARGE_IN_STOP_WORDS.some((word) => {
    if (withoutWake === word) return true;
    const regex = new RegExp(`^${word}(?=[^а-яёА-ЯЁa-zA-Z0-9]|$)`, 'i');
    return regex.test(withoutWake);
  });
};

export function cleanVoiceText(text: string): string {
  let t = text.replace(/(ээ+|мм+|аа+)/gi, '');
  t = t.replace(/\[.*?\]|\(.*?\)|<.*?>|\*.*?\*/g, '');
  t = t.replace(/(subtitles|субтитры|thanks for watching|спасибо за просмотр|продолжение следует|amara\.org)/gi, '');
  return t.replace(/\s+/g, ' ').trim();
}

const wb = (pattern: string) =>
  new RegExp(`(?<=^|[^а-яёА-ЯЁa-zA-Z0-9_.-])${pattern}(?=[^а-яёА-ЯЁa-zA-Z0-9_.-]|$)`, 'gi');

const BUILTIN_CORRECTIONS: [RegExp, string][] = [
  [wb('как\\s+джон'), 'как дела'],
  [wb('как\\s+дон'), 'как дела'],
  [wb('побела'), 'как дела'],
  [wb('а,?\\s*вообще,?\\s*музыку'), 'a.r.c. включи музыку'],
  [wb('а,?\\s*вообще'), 'a.r.c. включи'],
  [wb('а,?\\s*в общем,?\\s*музыку'), 'a.r.c. включи музыку'],
  [wb('а,?\\s*в общем'), 'a.r.c. включи'],
  [wb('в,?\\s*общем,?\\s*музыку'), 'a.r.c. включи музыку'],
  [wb('в,?\\s*общем'), 'a.r.c. включи'],
  [wb('а,?\\s*общем,?\\s*музыку'), 'a.r.c. включи музыку'],
  [wb('а,?\\s*общем'), 'a.r.c. включи'],
  [wb('харфклищем'), 'включи'],
  [wb('включим'), 'включи'],
  [wb('ключим'), 'включи'],
  [wb('мы запомнили'), 'музыку'],
  [wb('youyoutube'), 'youtube'],
  [wb('youyube'), 'ютуб'],
  [wb('ютубе'), 'ютуб'],
  [wb('ютюбе'), 'ютуб'],
  [wb('ютюб'), 'ютуб'],
  [wb('воцап'), 'whatsapp'],
  [wb('вацап'), 'whatsapp'],
  [wb('вацапп'), 'whatsapp'],
  [wb('телеграм'), 'telegram'],
  [wb('телега'), 'telegram'],
  [wb('гугл'), 'google'],
  [wb('яндекс'), 'yandex'],
  [wb('открый'), 'открой'],
  [wb('одкрой'), 'открой'],
  [wb('адкрой'), 'открой'],
  [wb('окрои'), 'открой'],
  [wb('закрои'), 'закрой'],
  [wb('запуст'), 'запусти'],
  [wb('плэй'), 'плей'],
  [wb('вопроизвед'), 'воспроизведи'],
  [wb('представьте'), 'представься'],
  [wb('представьтесь'), 'представься'],
  [wb('представся'), 'представься'],
  [wb('представьсе'), 'представься'],
  [wb('арк'), 'a.r.c.'],
  [wb('включи музыку'), 'включи музыку'],
  [wb('включи музу'), 'включи музыку'],
  [wb('включи что-нибудь'), 'включи музыку'],
  [wb('следующий трек'), 'следующий'],
  [wb('предыдущий трек'), 'предыдущий'],
  [wb('паузу'), 'пауза'],
  [wb('питон'), 'python'],
  [wb('джава'), 'java'],
  [wb('(?:в\\s*)?глузу\\s*кулака'), 'музыку вк'],
  [wb('глузу\\s*кулака'), 'музыку вк'],
  [wb('глузу'), 'музыку'],
  [wb('музыку\\s*лка'), 'музыку вк'],
  [wb('музыка\\s*лка'), 'музыка вк'],
  [wb('музыку\\s*кулака'), 'музыку вк'],
  [wb('музыка\\s*кулака'), 'музыка вк'],
  [wb('музыку\\s*века'), 'музыку вк'],
  [wb('музыку\\s*бка'), 'музыку вк'],
  [wb('музыку\\s*фк'), 'музыку вк'],
  [wb('музыку\\s*вка'), 'музыку вк'],
  [wb('музыку\\s*в\\s*ка'), 'музыку вк'],
  [wb('музыку\\s*ка'), 'музыку вк'],
  [wb('громче\\s*музыку\\s*лка'), 'громче музыку вк'],
  [wb('громче\\s*в\\s*глузу\\s*кулака'), 'громче музыку вк'],
  [wb('кулака'), 'вк'],
  [wb('лка'), 'вк'],
  [wb('каком я дела'), 'как у меня дела'],
  [wb('как оменя дела'), 'как у меня дела'],
  [wb('как уменя дела'), 'как у меня дела'],
  [wb('как отеля дела'), 'как у тебя дела'],
  [wb('чем снимаешься'), 'чем занимаешься'],
  [wb('снимаешься'), 'занимаешься'],
  [wb('ешься'), 'занимаешься'],
  [wb('натальи против'), 'на Дрейвене против Самиры'],
  [wb('наталье против'), 'на Дрейвене против Самиры'],
  [wb('на талии против'), 'на Дрейвене против Самиры'],
  [wb('на первом игреенд'), 'собрать первым в игре'],
  [wb('на первом игре'), 'собрать первым в игре'],
  [wb('на первом в игре'), 'собрать первым в игре'],
  [wb('первом игреенд'), 'первым в игре'],
  [wb('игреенд'), 'в игре'],
  [wb('игруенд'), 'в игре']
];

const BASE_VOCAB_MAP: Record<string, string> = {
  'youtube': 'youtube',
  'ютуб': 'ютуб',
  'whatsapp': 'whatsapp',
  'telegram': 'telegram',
  'google': 'google',
  'yandex': 'yandex',
  'открой': 'открой',
  'закрой': 'закрой',
  'запусти': 'запусти',
  'плей': 'плей',
  'воспроизведи': 'воспроизведи',
  'пауза': 'пауза',
  'python': 'python',
  'java': 'java',
  'погода': 'погода',
  'время': 'время',
  'настройки': 'настройки',
  'покажи': 'покажи',
  'очисти': 'очисти',
  'создай': 'создай',
  'найди': 'найди',
  'чат': 'чат',
  'консоль': 'консоль',
  'черновик': 'черновик',
  'реактор': 'реактор',
  'макросы': 'макросы',
  'помоги': 'помоги',
  'удали': 'удали',
  'выключи': 'выключи',
  'включи': 'включи',
  'привет': 'привет',
  'представься': 'представься',
  'представьте': 'представься',
  'представьтесь': 'представься',
  'представся': 'представься',
  'арк': 'a.r.c.',
  'arc': 'a.r.c.',
  'а.р.к.': 'a.r.c.',
  'a.r.c.': 'a.r.c.'
};

function mapItemInflection(suffix?: string): string {
  if (suffix === 'а') return 'предмета';
  if (suffix === 'ом') return 'предметом';
  if (suffix === 'ы') return 'предметы';
  if (suffix === 'ов') return 'предметов';
  if (suffix === 'е') return 'предмете';
  return 'предмет';
}

export function postProcessTranscriptionText(text: string, customCorrections?: Record<string, string>): string {
  let result = text.trim();
  if (!result) return '';

  if (customCorrections && Object.keys(customCorrections).length > 0) {
    for (const [wrong, correct] of Object.entries(customCorrections)) {
      if (wrong.trim()) {
        const escapedWrong = wrong.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
        result = result.replace(new RegExp(escapedWrong, 'gi'), correct);
      }
    }
  }

  for (const [regex, replacement] of BUILTIN_CORRECTIONS) {
    result = result.replace(regex, replacement);
  }

  result = result.replace(
    /\b(какой|какие|каким|какого|какому|каком|который|первый|первым|активный|активным|сборка|собрать|купить|собирать|новый|новым)\s+привет(а|ом|ы|ов|е)?\b/gi,
    (_m, p1, p2) => `${p1} ${mapItemInflection(p2)}`
  );

  result = result.replace(
    /\bпривет(а|ом|ы|ов|е)?\s+(собрать|купить|собирать|первым|первый|активировать|выбросить|продать)\b/gi,
    (_m, p1, p2) => `${mapItemInflection(p1)} ${p2}`
  );

  const vocabMap: Record<string, string> = { ...BASE_VOCAB_MAP };
  if (customCorrections && Object.keys(customCorrections).length > 0) {
    for (const [wrong, correct] of Object.entries(customCorrections)) {
      const wLower = wrong.trim().toLowerCase();
      const cLower = correct.trim().toLowerCase();
      if (wLower) vocabMap[wLower] = cLower;
    }
  }

  const words = result.split(/\s+/);
  const correctedWords = words.map((word) => {
    const match = word.match(/^([^\w\dа-яёА-ЯЁa-z]*)(.*?)([^\w\dа-яёА-ЯЁa-z]*)$/i);
    if (!match) return word;
    const [, prefix, cleanWord, suffix] = match;
    if (!cleanWord) return word;
    const cleanLower = cleanWord.toLowerCase();
    if (vocabMap[cleanLower] !== undefined) {
      return prefix + vocabMap[cleanLower] + suffix;
    }
    return word;
  });

  return correctedWords.join(' ');
}
