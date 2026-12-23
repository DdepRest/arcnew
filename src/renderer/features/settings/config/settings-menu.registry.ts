import {
  SlidersHorizontal,
  BrainCircuit,
  Mic,
  Cpu,
  History
} from 'lucide-vue-next';

export type SettingsTab = 'core' | 'intelligence' | 'voice' | 'system' | 'updates';

export interface SettingsSectionDef {
  id: string;
  labelRu: string;
  labelEn: string;
  keywords: string[];
}

export interface SettingsCategoryDef {
  id: SettingsTab;
  labelRu: string;
  labelEn: string;
  icon: any;
  sections: SettingsSectionDef[];
}

export interface FilteredCategoryDef extends SettingsCategoryDef {
  matchCount: number;
}

export const SETTINGS_MENU: SettingsCategoryDef[] = [
  {
    id: 'core',
    labelRu: 'Общие',
    labelEn: 'General',
    icon: SlidersHorizontal,
    sections: [
      {
        id: 'section-quick',
        labelRu: 'Быстрые настройки',
        labelEn: 'Quick Settings',
        keywords: ['general', 'quick', 'core', 'language', 'volume', 'auto', 'start', 'быстрые', 'параметры', 'настройки', 'язык', 'громкость', 'автозапуск', 'тема', 'эко']
      },
      {
        id: 'section-appearance',
        labelRu: 'Внешний вид',
        labelEn: 'Appearance',
        keywords: ['appearance', 'visuals', 'theme', 'color', 'dark', 'light', 'glass', 'blur', 'scale', 'внешний', 'вид', 'тема', 'цвет', 'оформление', 'стекло', 'масштаб']
      },
      {
        id: 'section-navigation',
        labelRu: 'Навигация',
        labelEn: 'Navigation',
        keywords: ['navigation', 'tabs', 'навигация', 'вкладки', 'панели', 'закрепленные']
      },
      {
        id: 'section-widgets',
        labelRu: 'Панели и виджеты',
        labelEn: 'Panels & Widgets',
        keywords: ['navigation', 'tabs', 'widgets', 'panels', 'dock', 'float', 'hud', 'навигация', 'вкладки', 'виджеты', 'панели', 'док', 'плавающие', 'сброс', 'пресеты']
      },
      {
        id: 'section-hotkeys',
        labelRu: 'Горячие клавиши',
        labelEn: 'Shortcuts',
        keywords: ['shortcuts', 'hotkeys', 'keys', 'клавиши', 'горячие', 'шорткаты', 'space', 'ctrl', 'esc']
      },
      {
        id: 'section-integrations',
        labelRu: 'Интеграции и веб-поиск',
        labelEn: 'Integrations & Web Search',
        keywords: ['integrations', 'vk', 'music', 'auth', 'token', 'интеграции', 'вк', 'музыка', 'авторизация', 'токен', 'web search', 'веб-поиск', 'duckduckgo', 'tavily', 'serper']
      }
    ]
  },
  {
    id: 'intelligence',
    labelRu: 'Интеллект',
    labelEn: 'Intelligence',
    icon: BrainCircuit,
    sections: [
      {
        id: 'section-routing',
        labelRu: 'Маршрутизация моделей',
        labelEn: 'Model Routing',
        keywords: ['router', 'routing', 'semantic', 'rules', 'smart', 'exclusive', 'маршрутизация', 'умный', 'маршрут', 'эксклюзивный']
      },
      {
        id: 'section-providers',
        labelRu: 'Облачные провайдеры',
        labelEn: 'Cloud Providers',
        keywords: ['providers', 'cloud', 'api', 'key', 'openai', 'gemini', 'anthropic', 'deepseek', 'провайдеры', 'облако', 'ключ']
      },
      {
        id: 'section-local-ai',
        labelRu: 'Локальный ИИ',
        labelEn: 'Local AI',
        keywords: ['local', 'model', 'ollama', 'gguf', 'offline', 'локальный', 'модель', 'ии', 'офлайн', 'чеклист']
      },
      {
        id: 'section-models',
        labelRu: 'Модели и загрузки',
        labelEn: 'Models & Downloads',
        keywords: ['hub', 'models', 'download', 'manager', 'hardware', 'cuda', 'хаб', 'модели', 'скачать', 'загрузки', 'оборудование']
      }
    ]
  },
  {
    id: 'voice',
    labelRu: 'Голос',
    labelEn: 'Voice',
    icon: Mic,
    sections: [
      {
        id: 'section-stt',
        labelRu: 'Распознавание речи',
        labelEn: 'Speech Recognition',
        keywords: ['stt', 'speech', 'recognition', 'whisper', 'sherpa', 'gigaam', 'vad', 'распознавание', 'речь', 'движок']
      },
      {
        id: 'section-tts',
        labelRu: 'Синтез речи',
        labelEn: 'Speech Synthesis',
        keywords: ['tts', 'speech', 'synthesis', 'voice', 'silero', 'edge', 'sapi', 'синтез', 'голос', 'диктор', 'кэш']
      },
      {
        id: 'section-voice-audio',
        labelRu: 'Микрофон и активация',
        labelEn: 'Microphone & Activation',
        keywords: ['voice', 'audio', 'microphone', 'vad', 'sensitivity', 'wake', 'word', 'арк', 'стоп', 'голос', 'аудио', 'микрофон', 'чувствительность', 'активация']
      }
    ]
  },
  {
    id: 'system',
    labelRu: 'Система',
    labelEn: 'System',
    icon: Cpu,
    sections: [
      {
        id: 'section-graphics',
        labelRu: 'Графика и 3D-Ядро',
        labelEn: 'Graphics & 3D Core',
        keywords: ['graphics', '3d', 'reactor', 'msaa', 'fxaa', 'ssaa', 'dpr', 'render scale', 'anisotropic', 'pmrem', 'bloom', 'hdr', 'halffloat', 'glsl', 'shader', 'particles', 'presets', 'графика', 'ядро', 'сглаживание', 'анизотропная', 'текстуры', 'свечение', 'шейдеры', 'частицы', 'пресеты', 'шаблоны', 'ультра']
      },
      {
        id: 'section-performance',
        labelRu: 'Производительность',
        labelEn: 'Performance',
        keywords: ['system', 'resources', 'graphics', 'quality', 'fps', 'background', 'система', 'ресурсы', 'графика', 'производительность']
      },
      {
        id: 'section-diagnostics',
        labelRu: 'Диагностика',
        labelEn: 'Diagnostics',
        keywords: ['diagnostics', 'monitoring', 'logs', 'fps', 'profiler', 'report', 'диагностика', 'мониторинг', 'логи', 'отчет']
      },
      {
        id: 'section-safety',
        labelRu: 'Безопасность',
        labelEn: 'Safety & Security',
        keywords: ['safety', 'security', 'confirm', 'shell', 'backup', 'безопасность', 'подтверждение', 'команды']
      },
      {
        id: 'section-storage',
        labelRu: 'Данные и хранилище',
        labelEn: 'Data & Storage',
        keywords: ['storage', 'data', 'database', 'sqlite', 'danger', 'reset', 'memory', 'хранилище', 'данные', 'сброс', 'память']
      }
    ]
  },
  {
    id: 'updates',
    labelRu: 'Обновления',
    labelEn: 'Updates',
    icon: History,
    sections: [
      {
        id: 'section-updates-latest',
        labelRu: 'Текущая сборка',
        labelEn: 'Current Build',
        keywords: ['updates', 'version', 'build', 'check', 'обновления', 'версия', 'сборка', 'текущая']
      },
      {
        id: 'section-updates-timeline',
        labelRu: 'История обновлений',
        labelEn: 'Release History',
        keywords: ['changelog', 'history', 'release', 'notes', 'история', 'обновлений', 'релизы', 'журнал', 'изменения']
      }
    ]
  }
];
